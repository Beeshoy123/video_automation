// ENGINE: Storage & Gate · used by: all rooms
const crypto = require('crypto');
const path = require('path');
const fsSync = require('fs');
const fs = fsSync.promises;
const { Transform, Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { LocalFfmpegCampaignProvider } = require('./campaign-media-provider');
const { finding, scoreboardFinding, rendering } = require('./clip-engine');
const { QuickClipService } = require('./quick-clip-service');

// Saved paths always use "/" so a config written on Windows also works elsewhere.
const toPosix = value => String(value || '').replaceAll('\\', '/');
const listValues = (value, { hashtags = false, maximum = 100 } = {}) => {
  const values = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/[,\n]+/) : []);
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const item = String(value).trim();
    const normalized = hashtags ? item.replace(/^#/, '') : item;
    if (!normalized || seen.has(normalized.toLowerCase())) continue;
    seen.add(normalized.toLowerCase());
    result.push(normalized);
    if (result.length === maximum) break;
  }
  return result;
};
const flagNames = value => Array.isArray(value)
  ? value
  : Object.entries(value || {}).filter(([, enabled]) => enabled === true).map(([flag]) => flag);
const DEFAULT_BANNED_AI_VISUAL_FLAGS = [
  'aiVisuals', 'aiGeneratedVisuals', 'containsAIGeneratedVisuals',
  'containsSyntheticMedia', 'syntheticVisuals'
];

const DEFAULT_CAMPAIGN = {
  id: 'new-campaign',
  name: 'New campaign',
  approvedFolder: 'data/campaigns/new-campaign/approved-footage',
  allowedExtensions: ['.mp4', '.mov', '.mxf', '.m4v'],
  requiredPhrases: [],
  allowedFootageIds: [],
  allowedAudioIds: ['original'],
  requiredHashtags: [],
  requiredTags: [],
  bannedAiVisualFlags: DEFAULT_BANNED_AI_VISUAL_FLAGS,
  aspectRatio: '9:16',
  maxDuration: 30
};
const MAX_CAMPAIGN_UPLOAD_BYTES = 2 * 1024 ** 3;

class CampaignIntakeService {
  constructor(rootDir, options = {}) {
    this.rootDir = rootDir;
    this.mediaProvider = options.mediaProvider || new LocalFfmpegCampaignProvider(options);
    this.quickClips = options.quickClips || new QuickClipService(rootDir);
    this.configPath = path.resolve(rootDir, 'data', 'campaigns', 'campaigns.json');
  }

  async listCampaigns() {
    const config = await this.readConfig();
    return { activeCampaignId: config.activeCampaignId, campaigns: config.campaigns.map(campaign => this.describe(campaign.id, campaign)) };
  }

  async createCampaign(input = {}) {
    const name = String(input.name || '').trim();
    const id = String(input.id || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    if (!name || !id) throw this.invalid('Campaign name is required');
    const maxDuration = input.maxDuration === undefined ? 30 : Number(input.maxDuration);
    if (!Number.isFinite(maxDuration) || maxDuration <= 0 || maxDuration > 30) {
      throw this.invalid('Campaign maximum duration must be greater than 0 and no more than 30 seconds');
    }
    const config = await this.readConfig();
    if (config.campaigns.some(campaign => campaign.id === id)) throw this.invalid('A campaign with that ID already exists');
    const campaign = {
      id,
      name: name.slice(0, 120),
      approvedFolder: `data/campaigns/${id}/approved-footage`,
      allowedExtensions: ['.mp4', '.mov', '.mxf', '.m4v'],
      requiredPhrases: Array.isArray(input.requiredPhrases) ? input.requiredPhrases.map(value => String(value).trim()).filter(Boolean).slice(0, 20) : [],
      captionPhrase: String(input.captionPhrase || '').trim().slice(0, 500),
      requiredMention: String(input.requiredMention || '').trim().slice(0, 100),
      maxHashtags: Math.max(1, Math.min(10, Number(input.maxHashtags) || 4)),
      allowedFootageIds: listValues(input.allowedFootageIds),
      allowedAudioIds: listValues(input.allowedAudioIds === undefined ? ['original'] : input.allowedAudioIds),
      requiredHashtags: listValues(input.requiredHashtags, { hashtags: true, maximum: 20 }),
      requiredTags: listValues(input.requiredTags, { maximum: 50 }),
      bannedAiVisualFlags: listValues(input.bannedAiVisualFlags === undefined ? DEFAULT_BANNED_AI_VISUAL_FLAGS : input.bannedAiVisualFlags),
      aspectRatio: String(input.aspectRatio || '9:16').trim(),
      maxDuration
    };
    config.campaigns.push(campaign);
    config.activeCampaignId = id;
    await this.writeConfig(config);
    return this.describe(id, campaign);
  }

  async setActiveCampaign(campaignId) {
    const config = await this.readConfig();
    if (!config.campaigns.some(campaign => campaign.id === campaignId)) throw this.invalid('Unknown campaign');
    config.activeCampaignId = campaignId;
    await this.writeConfig(config);
    return this.describe(campaignId, this.getCampaignFromConfig(config, campaignId));
  }

  getCampaign(campaignId, config) {
    return this.getCampaignFromConfig(config, campaignId);
  }

  getCampaignFromConfig(config, campaignId) {
    return config.campaigns.find(campaign => campaign.id === campaignId) || null;
  }

  async listAssets(campaignId) {
    const config = await this.readConfig();
    const campaign = this.requireCampaign(campaignId, config);
    try {
      const manifest = JSON.parse(await fs.readFile(this.manifestPath(campaignId), 'utf8'));
      const assets = (manifest.assets || []).map(asset => ({ ...asset, path: toPosix(asset.path), sourceFolder: toPosix(asset.sourceFolder) }));
      return { campaign: this.describe(campaignId, campaign), assets };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { campaign: this.describe(campaignId, campaign), assets: [] };
    }
  }

  async ingest(campaignId, input = {}) {
    const config = await this.readConfig();
    const campaign = this.requireCampaign(campaignId, config);
    const filename = this.safeFilename(input.filename);
    if (toPosix(String(input.sourceFolder || '').trim()) !== campaign.approvedFolder) {
      const error = new Error('Source file is outside the approved campaign folder');
      error.status = 400;
      throw error;
    }
    if (input.rightsConfirmed !== true) throw this.invalid('Confirm that you have the rights to use this video before uploading it');
    if (!campaign.allowedExtensions.includes(path.extname(filename).toLowerCase())) {
      const error = new Error('Only approved video file types are accepted: MP4, MOV, MXF, or M4V');
      error.status = 400;
      throw error;
    }
    const stream = input.stream || (Buffer.isBuffer(input.buffer) ? Readable.from([input.buffer]) : null);
    if (!stream || typeof stream.pipe !== 'function') {
      const error = new Error('A non-empty video file is required');
      error.status = 400;
      throw error;
    }

    const folder = path.resolve(this.rootDir, campaign.approvedFolder);
    await fs.mkdir(folder, { recursive: true });
    const temporaryPath = path.join(folder, `.upload-${crypto.randomUUID()}.part`);
    const hash = crypto.createHash('sha256');
    let sizeBytes = 0;
    try {
      await pipeline(stream, new Transform({
        transform: (chunk, _encoding, done) => {
          sizeBytes += chunk.length;
          if (sizeBytes > MAX_CAMPAIGN_UPLOAD_BYTES) {
            const error = new Error('The campaign video exceeds the 2 GB upload limit');
            error.status = 413;
            done(error);
            return;
          }
          hash.update(chunk);
          done(null, chunk);
        }
      }), fsSync.createWriteStream(temporaryPath, { flags: 'wx' }));
    } catch (error) {
      await fs.rm(temporaryPath, { force: true });
      throw error;
    }
    if (!sizeBytes) {
      await fs.rm(temporaryPath, { force: true });
      throw this.invalid('A non-empty video file is required');
    }
    const fileHash = hash.digest('hex');
    const storedName = `${fileHash.slice(0, 16)}-${filename}`;
    const filePath = path.resolve(folder, storedName);
    try {
      await fs.link(temporaryPath, filePath).catch(async error => {
        if (error.code !== 'EEXIST') throw error;
        const existing = await fs.stat(filePath);
        if (existing.size !== sizeBytes) throw new Error('An existing campaign file has a conflicting size');
      });
    } finally {
      await fs.rm(temporaryPath, { force: true });
    }

    const rightsConfirmedAt = new Date().toISOString();
    const asset = {
      id: `campaign_source_${crypto.randomUUID()}`,
      campaignId,
      filename,
      storedName,
      path: toPosix(path.relative(this.rootDir, filePath)),
      sourceFolder: campaign.approvedFolder,
      mimeType: input.contentType || 'application/octet-stream',
      sizeBytes,
      sha256: fileHash,
      rightsConfirmed: true,
      rightsConfirmedAt,
      provenance: { origin: 'user upload', approvedFolder: campaign.approvedFolder, capturedAt: rightsConfirmedAt, rightsConfirmedAt },
      status: 'approved_source'
    };
    const current = await this.listAssets(campaignId);
    const assets = [...current.assets.filter(item => item.sha256 !== fileHash), asset];
    await fs.writeFile(this.manifestPath(campaignId), JSON.stringify({ campaignId, assets }, null, 2));
    return asset;
  }

  async confirmAssetRights(campaignId, assetId, confirmed) {
    if (confirmed !== true) throw this.invalid('Confirm that you have the rights to use this video');
    const intake = await this.listAssets(campaignId);
    const asset = intake.assets.find(item => item.id === assetId);
    if (!asset) {
      const error = new Error('Campaign source asset not found');
      error.status = 404;
      throw error;
    }
    await fs.access(this.resolveAssetPath(asset));
    const confirmedAt = new Date().toISOString();
    const updated = {
      ...asset,
      rightsConfirmed: true,
      rightsConfirmedAt: confirmedAt,
      provenance: { ...asset.provenance, rightsConfirmedAt: confirmedAt }
    };
    const assets = intake.assets.map(item => item.id === assetId ? updated : item);
    await fs.writeFile(this.manifestPath(campaignId), JSON.stringify({ campaignId, assets }, null, 2));
    return updated;
  }

  async analyze(campaignId, assetId, options = {}) {
    const intake = await this.listAssets(campaignId);
    const asset = intake.assets.find(item => item.id === assetId);
    if (!asset) {
      const error = new Error('Approved source asset not found');
      error.status = 404;
      throw error;
    }
    const filePath = this.resolveAssetPath(asset);
    const metadata = await this.mediaProvider.probe(filePath);
    const duration = Number(metadata.duration || 0);
    const mode = options.mode || 'loudness';
    if (!['loudness', 'scoreboard'].includes(mode)) {
      throw Object.assign(new Error('Choose loudness or score-change analysis.'), { status: 400 });
    }

    const requestedLength = Number(options.clipSeconds);
    const clipSeconds = Number.isFinite(requestedLength) && requestedLength !== 0
      ? Math.min(30, Math.max(10, requestedLength))
      : 30;
    const requestedLimit = Number(options.maxClips);
    const maxClips = Number.isInteger(requestedLimit) && requestedLimit > 0
      ? Math.min(10, requestedLimit)
      : 5;
    let moments = [];

    if (duration >= 10) {
      if (typeof this.mediaProvider.run !== 'function') {
        throw new Error('Campaign media provider must support streamed moment analysis.');
      }
      const run = this.mediaProvider.run.bind(this.mediaProvider);
      if (mode === 'loudness') {
        if (!metadata.audio) {
          throw Object.assign(new Error('This video has no audio track for loudness analysis.'), { status: 400 });
        }
        const levels = await finding.audioLevels(filePath, run);
        moments = finding.findLoudMoments(levels, duration, clipSeconds, maxClips);
      } else {
        if (!metadata.video) {
          throw Object.assign(new Error('This source does not contain video for score-change analysis.'), { status: 400 });
        }
        moments = await scoreboardFinding.findScoreMoments({
          filePath,
          box: options.scoreBox || options.box,
          width: metadata.width,
          height: metadata.height,
          duration,
          run,
          maxClips
        });
      }
    }

    const proposals = this.buildProposals(duration, moments, mode, maxClips);
    const result = {
      assetId,
      duration,
      audio: metadata.audio,
      sceneChanges: [],
      mode,
      proposals,
      analyzedAt: new Date().toISOString()
    };
    await fs.writeFile(this.analysisPath(campaignId, assetId), JSON.stringify(result, null, 2));
    return result;
  }

  async saveLogo(campaignId, input = {}) {
    const config = await this.readConfig();
    const campaign = this.requireCampaign(campaignId, config);
    const filename = this.safeFilename(input.filename);
    if (!['.png', '.jpg', '.jpeg', '.webp'].includes(path.extname(filename).toLowerCase())) throw this.invalid('Logo must be a PNG, JPG, JPEG, or WebP image');
    if (!Buffer.isBuffer(input.buffer) || input.buffer.length === 0) throw this.invalid('A non-empty logo file is required');
    const folder = path.resolve(this.rootDir, 'data', 'campaigns', campaign.id);
    await fs.mkdir(folder, { recursive: true });
    const storedName = `official-logo${path.extname(filename).toLowerCase()}`;
    const logoPath = path.resolve(folder, storedName);
    await fs.writeFile(logoPath, input.buffer);
    campaign.logoPath = toPosix(path.relative(this.rootDir, logoPath));
    await this.writeConfig(config);
    return { campaign: this.describe(campaign.id, campaign), logoPath: campaign.logoPath };
  }

  async editorSource(campaignId, assetId) {
    const config = await this.readConfig();
    const campaign = this.requireCampaign(campaignId, config);
    const { assets } = await this.listAssets(campaignId);
    const asset = assets.find(item => item.id === assetId);
    if (!asset) throw this.invalid('Approved source asset not found');
    if (asset.rightsConfirmed !== true || !asset.rightsConfirmedAt) {
      throw this.invalid('Confirm that you have the rights to use this video before editing');
    }
    if (!campaign.logoPath) throw this.invalid('Upload the official campaign logo before editing');
    const logoPath = path.resolve(this.rootDir, campaign.logoPath);
    const campaignRoot = path.resolve(this.rootDir, 'data', 'campaigns', campaign.id);
    if (!logoPath.startsWith(`${campaignRoot}${path.sep}`)) throw this.invalid('Campaign logo path is not allowed');
    await fs.access(logoPath);
    const sourcePath = this.resolveAssetPath(asset);
    await fs.access(sourcePath);
    return { asset, sourcePath };
  }

  async renderClip(campaignId, input = {}) {
    const config = await this.readConfig();
    const campaign = this.requireCampaign(campaignId, config);
    const intake = await this.listAssets(campaignId);
    const asset = intake.assets.find(item => item.id === input.assetId);
    if (!asset) throw this.invalid('Approved source asset not found');
    if (asset.rightsConfirmed !== true || !asset.rightsConfirmedAt) {
      throw this.invalid('Confirm that you have the rights to use this video before rendering');
    }
    if (!campaign.logoPath) throw this.invalid('Upload the official campaign logo before rendering');
    const sourcePath = this.resolveAssetPath(asset);
    const logoPath = path.resolve(this.rootDir, campaign.logoPath);
    const campaignRoot = path.resolve(this.rootDir, 'data', 'campaigns', campaignId);
    if (!logoPath.startsWith(`${campaignRoot}${path.sep}`)) throw this.invalid('Campaign logo path is not allowed');
    await fs.access(logoPath);
    const startSeconds = Number(input.startSeconds);
    const duration = Number(input.duration);
    if (!Number.isFinite(startSeconds) || !Number.isFinite(duration) || duration < 10 || duration > 30) throw this.invalid('Clip duration must be between 10 and 30 seconds');
    const metadata = await this.mediaProvider.probe(sourcePath);
    if (!metadata.video || !metadata.width || !metadata.height) throw this.invalid('Approved source must contain a usable video picture');
    if (!metadata.audio) throw this.invalid('Approved source must contain original audio');
    if (startSeconds < 0 || startSeconds + duration > metadata.duration + 0.05) throw this.invalid('Clip window is outside the approved source duration');
    const caption = input.postCaption === undefined
      ? this.generateCaption(campaign, input)
      : { text: String(input.postCaption || '').trim(), validation: this.validateCaption(campaign, input.postCaption) };
    if (!caption.validation.valid) {
      const error = this.invalid(`Caption is not compliant: ${caption.validation.errors.join(', ')}`);
      error.code = 'CAPTION_INVALID';
      error.validation = caption.validation;
      throw error;
    }
    const postCaption = caption.text;
    const briefInput = input.brief && typeof input.brief === 'object' ? input.brief : {};
    const brief = {
      ...asset,
      ...briefInput,
      ...input,
      assetId: asset.id,
      audioId: input.audioId ?? briefInput.audioId ?? asset.audioId ?? 'original',
      tags: listValues(input.tags ?? briefInput.tags ?? campaign.requiredTags, { maximum: 100 }),
      postCaption,
      aspectRatio: input.aspectRatio || briefInput.aspectRatio || '9:16',
      duration
    };
    const requestedFlags = new Set([
      ...flagNames(asset.aiVisualFlags),
      ...flagNames(briefInput.aiVisualFlags),
      ...flagNames(input.aiVisualFlags)
    ]);
    brief.aiVisualFlags = (campaign.bannedAiVisualFlags || DEFAULT_BANNED_AI_VISUAL_FLAGS)
      .filter(flag => asset[flag] === true || brief[flag] === true || requestedFlags.has(flag));
    const briefValidation = this.validateExportBrief(campaign, brief);
    this.throwBriefValidation(briefValidation);
    const outputDir = path.resolve(this.rootDir, 'data', 'campaigns', campaignId, 'clips');
    await fs.mkdir(outputDir, { recursive: true });
    const aiVisualFlags = (campaign.bannedAiVisualFlags || DEFAULT_BANNED_AI_VISUAL_FLAGS)
      .filter(flag => brief[flag] === true || brief.aiVisualFlags.includes(flag));
    const subtitleText = String(input.subtitleText || '').trim();
    const requiredPhrases = (campaign.requiredPhrases || []).map(phrase => String(phrase).trim()).filter(Boolean);
    const campaignCaptions = this.timedCaptions(subtitleText, duration).concat(
      requiredPhrases.map((text, index) => ({
        start: index * duration / Math.max(1, requiredPhrases.length),
        end: (index + 1) * duration / Math.max(1, requiredPhrases.length),
        text,
        y: 30
      }))
    );
    const editorSettings = this.quickClips.cleanSettings(metadata, {
      ...(input.settings && typeof input.settings === 'object' ? input.settings : input),
      start: startSeconds,
      duration
    });
    const banner = String(editorSettings.banner || '').trim();
    editorSettings.banner = /#ad\b/i.test(banner) ? banner : `#ad${banner ? ` ${banner}` : ''}`.slice(0, 80);
    const captions = editorSettings.captions.concat(campaignCaptions.map(caption => ({
      ...caption,
      start: caption.start + startSeconds,
      end: caption.end + startSeconds
    })));
    const layout = editorSettings.layout;
    const captionsPath = path.join(outputDir, `clip-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.srt`);
    await fs.writeFile(captionsPath, this.buildTimedSrt(captions.map(caption => ({
      ...caption,
      start: caption.start - startSeconds,
      end: caption.end - startSeconds
    })), duration), 'utf8');
    let rendered;
    try {
      rendered = await rendering.renderClip({
        sourceId: asset.id,
        source: { file: sourcePath, duration: metadata.duration, width: metadata.width, height: metadata.height, hasAudio: metadata.audio },
        settings: {
          ...editorSettings,
          logoPath,
          captions,
        },
        folder: outputDir,
        fontsDir: path.resolve(this.rootDir, 'dashboard', 'fonts'),
        run: this.mediaProvider.run.bind(this.mediaProvider)
      });
    } catch (error) {
      await fs.rm(captionsPath, { force: true });
      throw error;
    }
    const outputPath = path.join(outputDir, rendered.file);
    const outputMetadata = await this.mediaProvider.probe(outputPath);
    if (!outputMetadata.audio || outputMetadata.duration < 10 || outputMetadata.duration > 30.1) throw new Error('Rendered campaign clip failed MP4 audio or duration validation');
    const relativeOutput = toPosix(path.relative(this.rootDir, outputPath));
    const result = {
      campaignId,
      assetId: asset.id,
      sourcePath: asset.path,
      logoPath: campaign.logoPath,
      outputPath: relativeOutput,
      captionsPath: toPosix(path.relative(this.rootDir, captionsPath)),
      startSeconds,
      duration,
      layout,
      banner: editorSettings.banner,
      cuts: editorSettings.cuts,
      format: '9:16',
      originalAudioOnly: true,
      addedMusic: false,
      audioId: brief.audioId,
      tags: brief.tags,
      aiVisualFlags,
      rightsConfirmed: asset.rightsConfirmed,
      rightsConfirmedAt: asset.rightsConfirmedAt,
      provider: this.mediaProvider.describe(),
      requiredPhrases,
      postCaption,
      captionText: postCaption,
      subtitleText,
      captionValidation: caption.validation,
      createdAt: new Date().toISOString()
    };
    await fs.writeFile(`${outputPath}.json`, JSON.stringify(result, null, 2));
    return result;
  }

  async renderBatch(campaignId, input = {}) {
    const proposals = Array.isArray(input.proposals) ? input.proposals.slice(0, 20) : [];
    if (!proposals.length) throw this.invalid('At least one highlight proposal is required');
    const results = [];
    const failures = [];
    for (const [index, proposal] of proposals.entries()) {
      try {
        results.push(await this.renderClip(campaignId, {
          ...input,
          assetId: input.assetId,
          startSeconds: proposal.startSeconds,
          duration: proposal.duration,
          subtitleText: proposal.subtitleText || input.subtitleText,
          body: proposal.body || input.body,
          captionText: proposal.captionText || input.captionText
        }));
      } catch (error) {
        failures.push({
          proposalId: proposal.id || null,
          startSeconds: proposal.startSeconds,
          duration: proposal.duration,
          error: error.message,
          ...(error.code && { code: error.code }),
          ...(error.validation && { validation: error.validation })
        });
      }
      if (typeof input.onProgress === 'function') await input.onProgress({ completed: index + 1, total: proposals.length, rendered: results.length, failed: failures.length });
    }
    return { campaignId, requested: proposals.length, rendered: results.length, failed: failures.length, results, failures };
  }

  timedCaptions(text, duration) {
    const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    const chunks = [];
    for (let index = 0; index < words.length; index += 5) chunks.push(words.slice(index, index + 5).join(' '));
    const segment = Number(duration) / Math.max(1, chunks.length);
    return chunks.map((chunk, index) => ({
      start: index * segment,
      end: Math.min(Number(duration), (index + 1) * segment),
      text: chunk,
      y: 75
    }));
  }

  buildTimedSrt(captions, duration) {
    const cues = Array.isArray(captions) ? captions : this.timedCaptions(captions, duration);
    return cues.filter(cue => String(cue.text || '').trim() && cue.end > cue.start)
      .map((cue, index) => `${index + 1}\n${this.srtTime(cue.start)} --> ${this.srtTime(Math.min(Number(duration), cue.end))}\n${String(cue.text).trim()}\n`)
      .join('\n');
  }

  srtTime(seconds) {
    const milliseconds = Math.max(0, Math.round(Number(seconds || 0) * 1000));
    const hours = Math.floor(milliseconds / 3600000);
    const minutes = Math.floor((milliseconds % 3600000) / 60000);
    const secs = Math.floor((milliseconds % 60000) / 1000);
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(milliseconds % 1000).padStart(3, '0')}`;
  }

  generateCaption(campaign, input = {}) {
    const body = String(input.body || input.captionBody || input.captionText || 'Highlight moment').trim().replace(/\r?\n/g, ' ');
    const exactPhrase = String(campaign.captionPhrase || '').trim();
    const mention = String(campaign.requiredMention || '').trim();
    const disclosure = ['#Ad', '#Advertisement', '#Sponsored'].includes(input.disclosure) ? input.disclosure : '#Ad';
    const hashtags = (Array.isArray(input.hashtags) ? input.hashtags : String(input.hashtags || '').split(/[ ,]+/))
      .map(tag => String(tag).trim().replace(/^#/, ''))
      .filter(Boolean)
      .filter(tag => !['ad', 'advertisement', 'sponsored'].includes(tag.toLowerCase()));
    const maxAdditional = Math.max(0, (campaign.maxHashtags || 4) - 1);
    const selectedHashtags = [...new Set([...(campaign.requiredHashtags || []), ...hashtags])]
      .slice(0, maxAdditional).map(tag => `#${tag.replace(/^#/, '')}`);
    const textParts = [body, mention, exactPhrase].filter(Boolean);
    const text = `${textParts.join('\n\n')}\n\n${disclosure}${selectedHashtags.length ? `\n${selectedHashtags.join(' ')}` : ''}`;
    const validation = this.validateCaption(campaign, text);
    if (!validation.valid) {
      const error = this.invalid(`Caption is not compliant: ${validation.errors.join(', ')}`);
      error.code = 'CAPTION_INVALID';
      error.validation = validation;
      throw error;
    }
    return { text, validation };
  }

  validateCaption(campaign, captionText) {
    const caption = String(captionText || '').trim();
    const lines = caption.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const disclosureIndex = lines.findIndex(line => /^(#Ad|#Advertisement|#Sponsored)$/.test(line));
    const firstHashtagIndex = lines.findIndex(line => line.startsWith('#'));
    const hashtags = caption.match(/#[A-Za-z0-9_]+/g) || [];
    const errors = [];
    if (campaign.captionPhrase && !caption.includes(campaign.captionPhrase)) errors.push('exact required phrase is missing');
    if (campaign.requiredMention && !caption.includes(campaign.requiredMention)) errors.push('required account mention is missing');
    if (disclosureIndex < 0 || disclosureIndex !== firstHashtagIndex) errors.push('FTC disclosure must be the first hashtag on its own line');
    if (hashtags.length > (campaign.maxHashtags || 4)) errors.push(`no more than ${campaign.maxHashtags || 4} hashtags are allowed`);
    return { valid: errors.length === 0, errors, disclosure: disclosureIndex >= 0 ? lines[disclosureIndex] : null, hashtagCount: hashtags.length };
  }

  validateExportBrief(campaign, brief = {}) {
    const errors = [];
    const add = (code, field, message) => errors.push({ code, field, message });
    const footageId = String(brief.footageId || brief.assetId || '');
    const allowedFootageIds = campaign.allowedFootageIds || [];
    if (!footageId) add('FOOTAGE_ID_REQUIRED', 'assetId', 'An approved footage ID is required');
    else if (allowedFootageIds.length && !allowedFootageIds.includes(footageId)) {
      add('FOOTAGE_ID_NOT_ALLOWED', 'assetId', `Footage ID ${footageId} is not allowed for this campaign`);
    }

    const audioId = String(brief.audioId || 'original');
    const allowedAudioIds = campaign.allowedAudioIds || ['original'];
    if (!allowedAudioIds.includes(audioId)) {
      add('AUDIO_ID_NOT_ALLOWED', 'audioId', `Audio ID ${audioId} is not allowed for this campaign`);
    }
    if (audioId !== 'original') {
      add('AUDIO_ID_UNSUPPORTED', 'audioId', 'Campaign exports currently support only the original source audio');
    }

    const caption = String(brief.postCaption || brief.captionText || '');
    const hashtags = new Set((caption.match(/#[\p{L}\p{N}_]+/gu) || []).map(tag => tag.slice(1).toLowerCase()));
    for (const hashtag of campaign.requiredHashtags || []) {
      if (!hashtags.has(String(hashtag).replace(/^#/, '').toLowerCase())) {
        add('REQUIRED_HASHTAG_MISSING', 'postCaption', `Required hashtag #${String(hashtag).replace(/^#/, '')} is missing`);
      }
    }
    const tags = new Set(listValues(brief.tags, { maximum: 100 }).map(tag => tag.toLowerCase()));
    for (const tag of campaign.requiredTags || []) {
      if (!tags.has(String(tag).toLowerCase())) add('REQUIRED_TAG_MISSING', 'tags', `Required tag "${tag}" is missing`);
    }

    const flagged = new Set(flagNames(brief.aiVisualFlags));
    for (const flag of campaign.bannedAiVisualFlags || DEFAULT_BANNED_AI_VISUAL_FLAGS) {
      if (brief[flag] === true || flagged.has(flag)) {
        add('AI_VISUAL_FLAG_BANNED', flag, `Campaign policy prohibits the ${flag} flag`);
      }
    }

    const expectedRatio = this.aspectRatioValue(campaign.aspectRatio || '9:16');
    const actualRatio = brief.width > 0 && brief.height > 0
      ? Number(brief.width) / Number(brief.height)
      : this.aspectRatioValue(brief.aspectRatio);
    if (!Number.isFinite(expectedRatio) || !Number.isFinite(actualRatio) || Math.abs(expectedRatio - actualRatio) > 0.0001) {
      add('ASPECT_RATIO_MISMATCH', 'aspectRatio', `Expected ${campaign.aspectRatio || '9:16'} aspect ratio`);
    }

    const duration = Number(brief.duration);
    const maxDuration = Number(campaign.maxDuration ?? 30);
    if (!Number.isFinite(maxDuration) || maxDuration <= 0 ||
      !Number.isFinite(duration) || duration <= 0 || duration > maxDuration + 0.05) {
      add('MAX_DURATION_EXCEEDED', 'duration', `Duration must be positive and no longer than ${campaign.maxDuration ?? 30} seconds`);
    }
    return { valid: errors.length === 0, errors };
  }

  aspectRatioValue(value) {
    const match = String(value || '').trim().match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
    return match ? Number(match[1]) / Number(match[2]) : NaN;
  }

  throwBriefValidation(validation) {
    if (validation.valid) return;
    const error = this.invalid('Campaign export brief failed validation');
    error.status = 422;
    error.code = 'CAMPAIGN_BRIEF_INVALID';
    error.validation = validation;
    throw error;
  }

  async exportPackage(campaignId, input = {}) {
    const config = await this.readConfig();
    const campaign = this.requireCampaign(campaignId, config);
    const clip = await this.readClipManifest(campaignId, input.outputPath);
    const media = await this.mediaProvider.probe(path.resolve(this.rootDir, clip.outputPath));
    const validation = this.validateExportBrief(campaign, {
      ...clip,
      width: media.width,
      height: media.height,
      duration: media.duration
    });
    this.throwBriefValidation(validation);
    const report = await this.reviewPackage(campaignId, input);
    const outputDir = path.resolve(this.rootDir, 'data', 'campaigns', campaignId, 'exports', path.basename(clip.outputPath, '.mp4'));
    await fs.mkdir(outputDir, { recursive: true });
    const reportPath = path.join(outputDir, 'compliance-report.json');
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
    if (!report.passed) {
      const error = this.invalid('Export blocked: campaign compliance checks failed');
      error.code = 'CAMPAIGN_COMPLIANCE_BLOCKED';
      error.report = report;
      throw error;
    }
    const sourcePath = path.resolve(this.rootDir, clip.outputPath);
    const platformFiles = {};
    for (const platform of ['tiktok', 'instagram-reels', 'youtube-shorts']) {
      const target = path.join(outputDir, `${platform}.mp4`);
      await fs.copyFile(sourcePath, target);
      platformFiles[platform] = toPosix(path.relative(this.rootDir, target));
    }
    const captionPath = path.join(outputDir, 'caption.txt');
    await fs.writeFile(captionPath, clip.postCaption || clip.captionText, 'utf8');
    const captionsPath = path.join(outputDir, 'captions.srt');
    await fs.copyFile(path.resolve(this.rootDir, clip.captionsPath), captionsPath);
    const provenancePath = path.join(outputDir, 'provenance.json');
    await fs.writeFile(provenancePath, JSON.stringify({
      source: clip.sourcePath,
      sourceAssetId: clip.assetId,
      sourceFolder: campaign.approvedFolder,
      rightsConfirmed: clip.rightsConfirmed === true,
      rightsConfirmedAt: clip.rightsConfirmedAt || null,
      logo: clip.logoPath,
      generatedClip: clip.outputPath,
      captions: clip.captionsPath,
      audioId: clip.audioId,
      tags: clip.tags || [],
      provider: clip.provider || null
    }, null, 2));
    return { campaignId, packageId: path.basename(outputDir), passed: true, files: { ...platformFiles, caption: toPosix(path.relative(this.rootDir, captionPath)), captions: toPosix(path.relative(this.rootDir, captionsPath)), complianceReport: toPosix(path.relative(this.rootDir, reportPath)), provenance: toPosix(path.relative(this.rootDir, provenancePath)) }, report };
  }

  async reviewPackage(campaignId, input = {}) {
    const config = await this.readConfig();
    const campaign = this.requireCampaign(campaignId, config);
    const clip = await this.readClipManifest(campaignId, input.outputPath);
    const checks = await this.complianceChecks(campaign, clip);
    return { campaignId, clip: clip.outputPath, generatedAt: new Date().toISOString(), checks, passed: checks.every(check => check.passed) };
  }

  async readClipManifest(campaignId, outputPath) {
    const relative = toPosix(outputPath);
    const campaignRoot = path.resolve(this.rootDir, 'data', 'campaigns', campaignId, 'clips');
    const resolved = path.resolve(this.rootDir, relative);
    if (!resolved.startsWith(`${campaignRoot}${path.sep}`) || path.extname(resolved).toLowerCase() !== '.mp4') throw this.invalid('Rendered clip path is not allowed');
    const manifest = JSON.parse(await fs.readFile(`${resolved}.json`, 'utf8'));
    await fs.access(resolved);
    for (const key of ['outputPath', 'sourcePath', 'logoPath', 'captionsPath']) {
      if (manifest[key]) manifest[key] = toPosix(manifest[key]);
    }
    return manifest;
  }

  async complianceChecks(campaign, clip) {
    const outputPath = path.resolve(this.rootDir, clip.outputPath);
    const sourcePath = path.resolve(this.rootDir, clip.sourcePath);
    const logoPath = path.resolve(this.rootDir, clip.logoPath);
    const metadata = await this.mediaProvider.probe(outputPath);
    const sourceInsideFolder = sourcePath.startsWith(`${path.resolve(this.rootDir, campaign.approvedFolder)}${path.sep}`);
    const caption = String(clip.postCaption || clip.captionText || '').trim();
    const disclosure = /^(#Ad|#Advertisement|#Sponsored)$/im.test(caption);
    const disclosureLine = caption.split(/\r?\n/).findIndex(line => /^(#Ad|#Advertisement|#Sponsored)$/.test(line.trim()));
    const firstHashtag = caption.split(/\r?\n/).findIndex(line => line.trim().startsWith('#'));
    const hashtags = caption.match(/#[A-Za-z0-9_]+/g) || [];
    const exactPhrase = campaign.captionPhrase ? caption.includes(campaign.captionPhrase) : true;
    const mention = campaign.requiredMention ? caption.includes(campaign.requiredMention) : true;
    const sourceAsset = (await this.listAssets(campaign.id)).assets.find(item => item.id === clip.assetId);
    const campaignRoot = path.resolve(this.rootDir, 'data', 'campaigns', campaign.id);
    const clipsRoot = path.resolve(campaignRoot, 'clips');
    const sourceMatchesAsset = sourceAsset
      && path.resolve(this.rootDir, sourceAsset.path) === sourcePath
      && sourcePath.startsWith(`${path.resolve(this.rootDir, campaign.approvedFolder)}${path.sep}`);
    const logoInsideCampaign = logoPath.startsWith(`${campaignRoot}${path.sep}`);
    const captionsPath = clip.captionsPath ? path.resolve(this.rootDir, clip.captionsPath) : '';
    const captionsInsideCampaign = captionsPath.startsWith(`${clipsRoot}${path.sep}`);
    const hasTimedCaptions = captionsInsideCampaign && await this.exists(captionsPath);
    const briefValidation = this.validateExportBrief(campaign, {
      ...clip,
      width: metadata.width,
      height: metadata.height,
      duration: metadata.duration
    });
    const checks = [
      { id: 'approved_source', label: 'Approved source asset only', passed: sourceInsideFolder && Boolean(sourceMatchesAsset) },
      { id: 'rights_confirmation', label: 'Rights confirmation recorded', passed: clip.rightsConfirmed === true && Boolean(clip.rightsConfirmedAt) && sourceAsset?.rightsConfirmed === true && Boolean(sourceAsset.rightsConfirmedAt) },
      { id: 'logo', label: 'Official logo present', passed: Boolean(clip.logoPath) && logoInsideCampaign && await this.exists(logoPath) },
      { id: 'on_screen_text', label: 'Required on-screen phrases recorded', passed: (campaign.requiredPhrases || []).every(phrase => clip.requiredPhrases?.includes(phrase)) },
      { id: 'original_audio', label: 'Original audio only', passed: clip.originalAudioOnly === true && clip.addedMusic === false && metadata.audio },
      { id: 'vertical', label: '9:16 format', passed: metadata.width === 1080 && metadata.height === 1920 },
      { id: 'minimum_duration', label: 'Minimum 10 seconds', passed: metadata.duration >= 10 },
      { id: 'maximum_duration', label: 'Maximum 30 seconds', passed: metadata.duration <= 30.1 },
      { id: 'campaign_export_brief', label: 'Campaign export brief', passed: briefValidation.valid },
      { id: 'valid_mp4', label: 'Valid MP4 with video and audio', passed: metadata.video && metadata.audio },
      { id: 'ad_banner', label: '#ad in video banner', passed: /#ad\b/i.test(String(clip.banner || '')) },
      { id: 'english_captions', label: 'English captions present', passed: /[A-Za-z]/.test(caption) && !/[\u0400-\u04FF\u4E00-\u9FFF]/.test(caption) },
      { id: 'timed_captions', label: 'On-video captions present when provided', passed: !(clip.subtitleText || (clip.requiredPhrases || []).length) || hasTimedCaptions },
      { id: 'caption_phrase', label: 'Exact caption phrase', passed: exactPhrase },
      { id: 'mention', label: 'Required account mention', passed: mention },
      { id: 'ftc_disclosure', label: 'FTC disclosure placement', passed: disclosure && disclosureLine >= 0 && disclosureLine === firstHashtag },
      { id: 'hashtag_limit', label: 'Hashtag limit', passed: hashtags.length <= (campaign.maxHashtags || 4) }
    ];
    return checks;
  }

  resolveAssetPath(asset) {
    const resolved = path.resolve(this.rootDir, asset.path);
    const approvedRoot = path.resolve(this.rootDir, asset.sourceFolder);
    if (!resolved.startsWith(`${approvedRoot}${path.sep}`)) throw new Error('Source asset path is outside the approved folder');
    return resolved;
  }

  async exists(filePath) {
    try { await fs.access(filePath); return true; } catch (_error) { return false; }
  }

  buildProposals(duration, moments, mode = 'loudness', limit = 20) {
    const signal = mode === 'scoreboard' ? 'scoreChange' : 'loudness';
    return moments
      .filter(moment => Number.isFinite(moment.start)
        && Number.isFinite(moment.duration)
        && moment.start >= 0
        && moment.duration >= 10
        && moment.duration <= 30
        && moment.start + moment.duration <= duration + 0.001)
      .slice(0, limit)
      .map((moment, index) => ({
        id: `highlight_${index + 1}`,
        ...moment,
        startSeconds: moment.start,
        signals: { [signal]: true },
        rationale: moment.reason,
        eligible: true
      }));
  }

  analysisPath(campaignId, assetId) {
    return path.resolve(this.rootDir, 'data', 'campaigns', campaignId, `${assetId}-analysis.json`);
  }

  manifestPath(campaignId) {
    return path.resolve(this.rootDir, 'data', 'campaigns', campaignId, 'source-manifest.json');
  }

  describe(campaignId, campaign) {
    return {
      id: campaignId,
      name: campaign.name,
      approvedFolder: campaign.approvedFolder,
      allowedExtensions: campaign.allowedExtensions,
      requiredPhrases: campaign.requiredPhrases || [],
      captionPhrase: campaign.captionPhrase || '',
      requiredMention: campaign.requiredMention || '',
      maxHashtags: campaign.maxHashtags || 4,
      allowedFootageIds: campaign.allowedFootageIds || [],
      allowedAudioIds: campaign.allowedAudioIds || ['original'],
      requiredHashtags: campaign.requiredHashtags || [],
      requiredTags: campaign.requiredTags || [],
      bannedAiVisualFlags: campaign.bannedAiVisualFlags || DEFAULT_BANNED_AI_VISUAL_FLAGS,
      aspectRatio: campaign.aspectRatio || '9:16',
      maxDuration: campaign.maxDuration ?? 30,
      logoPath: campaign.logoPath || null
    };
  }

  requireCampaign(campaignId, config) {
    const campaign = this.getCampaign(campaignId, config);
    if (!campaign) {
      const error = new Error('Unknown campaign');
      error.status = 404;
      throw error;
    }
    return campaign;
  }

  async readConfig() {
    try {
      const config = JSON.parse(await fs.readFile(this.configPath, 'utf8'));
      const campaigns = (Array.isArray(config.campaigns) ? config.campaigns : []).map(campaign => ({
        ...campaign,
        approvedFolder: toPosix(campaign.approvedFolder),
        ...(campaign.logoPath ? { logoPath: toPosix(campaign.logoPath) } : {}),
        allowedFootageIds: listValues(campaign.allowedFootageIds),
        allowedAudioIds: listValues(campaign.allowedAudioIds === undefined ? ['original'] : campaign.allowedAudioIds),
        requiredHashtags: listValues(campaign.requiredHashtags, { hashtags: true, maximum: 20 }),
        requiredTags: listValues(campaign.requiredTags, { maximum: 50 }),
        bannedAiVisualFlags: listValues(campaign.bannedAiVisualFlags === undefined ? DEFAULT_BANNED_AI_VISUAL_FLAGS : campaign.bannedAiVisualFlags),
        aspectRatio: String(campaign.aspectRatio || '9:16').trim(),
        maxDuration: campaign.maxDuration === undefined ? 30 : Number(campaign.maxDuration)
      }));
      return { activeCampaignId: config.activeCampaignId, campaigns };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const config = { activeCampaignId: DEFAULT_CAMPAIGN.id, campaigns: [DEFAULT_CAMPAIGN] };
      await this.writeConfig(config);
      return config;
    }
  }

  async writeConfig(config) {
    await fs.mkdir(path.dirname(this.configPath), { recursive: true });
    await fs.writeFile(this.configPath, JSON.stringify(config, null, 2));
  }

  invalid(message) {
    const error = new Error(message);
    error.status = 400;
    return error;
  }

  safeFilename(value) {
    const filename = path.basename(String(value || '').trim());
    if (!filename || filename === '.' || filename === '..' || filename.length > 180 || /[\0<>:"/\\|?*]/.test(filename)) {
      const error = new Error('A safe video filename is required');
      error.status = 400;
      throw error;
    }
    return filename;
  }
}

module.exports = { CampaignIntakeService };