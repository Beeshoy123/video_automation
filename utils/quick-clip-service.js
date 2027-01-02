// ENGINE: FFmpeg & Cut · used by: Clip to Shorts
// Quick clip: any long video in, vertical MP4 Shorts out. No campaign rules, no logo.
// Each source lives in data/clips/<id>/ with its upload, a source.json and its rendered clips.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const { getFFmpegPath, probeMedia, runFFmpeg } = require('./ffmpeg');
const { finding, framing, captions, rendering } = require('./clip-engine');
const { CAPTION_STYLES } = captions;
const linkImport = require('./link-import');
const localTranscription = require('./clip-engine/transcription');
const tighten = require('./clip-engine/tighten');
const { findSceneMoments } = require('./clip-engine/scene-finding');
const { findScoreMoments } = require('./clip-engine/scoreboard-finding');
const speechFinding = require('./clip-engine/speech-finding');
const { DEFAULT_OVERLAP_THRESHOLD, findDuplicateRange } = require('./clip-engine/source-time-ranges');
const { AITextService } = require('./ai-text-service');

const EXTENSIONS = ['.mp4', '.mov', '.m4v', '.webm'];
const SOURCE_ID = /^src_[0-9a-f]{32}$/;
const CLIP_FILE = /^clip-\d+-[0-9a-f]{6}\.mp4$/;
const { MIN_SECONDS, MAX_SECONDS, BIN_SECONDS } = finding;

const invalid = (message, status = 400) => Object.assign(new Error(message), { status });
const clamp = (value, min, max, fallback) => {
  const number = value === undefined || value === null || value === '' ? NaN : Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

class QuickClipService {
  constructor(rootDir, options = {}) {
    this.root = path.resolve(rootDir, 'data', 'clips');
    this.fontsDir = path.resolve(__dirname, '..', 'dashboard', 'fonts');
    this.maxUploadBytes = Number(options.maxUploadBytes || Number(process.env.MAX_CLIP_UPLOAD_GB || 4) * 1024 ** 3);
    this.downloader = options.downloader; // defaults to yt-dlp
    this.whisperCommand = options.whisperCommand;
    this.whisperModelPath = options.whisperModelPath;
    this.db = options.db || null;
    this.aiTextService = options.aiTextService || null;
    this.rangeOverlapThreshold = options.rangeOverlapThreshold ?? DEFAULT_OVERLAP_THRESHOLD;
    this.renderLocks = new Map();
  }

  ffmpegPath() {
    const preferred = getFFmpegPath();
    return preferred === 'ffmpeg' || fs.existsSync(preferred) ? preferred : 'ffmpeg';
  }

  folder(sourceId) {
    if (!SOURCE_ID.test(String(sourceId))) throw invalid('Unknown video', 404);
    return path.join(this.root, sourceId);
  }

  // ----- sources -----
  async saveUpload(stream, filename) {
    const name = path.basename(String(filename || '').replaceAll('\\', '/')).slice(0, 180);
    const extension = path.extname(name).toLowerCase();
    if (!EXTENSIONS.includes(extension)) throw invalid('Use an MP4, MOV, M4V or WebM video');
    const { id, folder } = await this.newFolder();
    const filePath = path.join(folder, `source${extension}`);
    try {
      let bytes = 0;
      const limit = this.maxUploadBytes;
      const counter = new Transform({
        transform(chunk, _encoding, done) {
          bytes += chunk.length;
          done(bytes > limit ? invalid('The video is larger than the upload limit (MAX_CLIP_UPLOAD_GB)', 413) : null, chunk);
        }
      });
      // Written straight to disk, so a large video is never held in memory.
      await pipeline(stream, counter, fs.createWriteStream(filePath));
      if (!bytes) throw invalid('The uploaded file is empty');
      return await this.register(id, name, `source${extension}`, bytes);
    } catch (error) {
      await fs.promises.rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async registerReference(filePath, filename, reference = {}) {
    const name = path.basename(String(filename || '').replaceAll('\\', '/')).slice(0, 180);
    const extension = path.extname(name).toLowerCase();
    if (!EXTENSIONS.includes(extension) && extension !== '.mxf') throw invalid('Use an MP4, MOV, M4V, MXF or WebM video');
    const resolved = path.resolve(filePath);
    const { id, folder } = await this.newFolder();
    try {
      const file = `source${extension}`;
      const target = path.join(folder, file);
      const stats = await fs.promises.stat(resolved);
      await fs.promises.symlink(resolved, target);
      const source = await this.register(id, name, file, stats.size);
      if (reference.campaignId && reference.assetId) {
        Object.assign(source, { campaignId: String(reference.campaignId), campaignAssetId: String(reference.assetId) });
        await fs.promises.writeFile(path.join(folder, 'source.json'), JSON.stringify(source, null, 2));
      }
      return source;
    } catch (error) {
      await fs.promises.rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async importLink(link, { onProgress } = {}) {
    const url = linkImport.youtubeUrl(link);
    const { id, folder } = await this.newFolder();
    try {
      const { title, heatmap } = await linkImport.download(url, folder, { command: this.downloader, maxBytes: this.maxUploadBytes, ffmpegPath: this.ffmpegPath(), onProgress });
      const file = (await fs.promises.readdir(folder)).find(entry => EXTENSIONS.some(extension => entry === `source${extension}`));
      if (!file) throw invalid('Nothing was downloaded. Live streams and videos over the size limit are skipped.');
      const { size } = await fs.promises.stat(path.join(folder, file));
      if (size > this.maxUploadBytes) throw invalid('The video is larger than the upload limit (MAX_CLIP_UPLOAD_GB)', 413);
      return await this.register(id, (title || 'YouTube video').slice(0, 180), file, size, heatmap);
    } catch (error) {
      await fs.promises.rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async newFolder() {
    const id = `src_${crypto.randomUUID().replaceAll('-', '')}`;
    const folder = this.folder(id);
    await fs.promises.mkdir(folder, { recursive: true });
    return { id, folder };
  }

  // Shared by upload and link import: check the file is usable, then list it.
  async register(id, name, file, sizeBytes, heatmap) {
    const folder = this.folder(id);
    const media = await this.probe(path.join(folder, file));
    if (!media.video) throw invalid('That file has no video picture');
    if (!(media.duration >= MIN_SECONDS)) throw invalid(`The video must be at least ${MIN_SECONDS} seconds long`);
    const source = { id, name, file, sizeBytes, duration: media.duration, width: media.width, height: media.height, hasAudio: media.audio, createdAt: new Date().toISOString() };
    if (Array.isArray(heatmap)) source.heatmap = heatmap;
    await fs.promises.writeFile(path.join(folder, 'source.json'), JSON.stringify(source, null, 2));
    return source;
  }

  probe(filePath) {
    return probeMedia(filePath, this.ffmpegPath());
  }

  async getSource(sourceId) {
    try {
      return JSON.parse(await fs.promises.readFile(path.join(this.folder(sourceId), 'source.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw invalid('Unknown video', 404);
      throw error;
    }
  }

  async listSources() {
    const names = await fs.promises.readdir(this.root).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const sources = await Promise.all(names.filter(name => SOURCE_ID.test(name)).map(async name => {
      const source = await this.getSource(name).catch(() => null);
      return source && { ...source, clips: await this.listClips(name) };
    }));
    return sources.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listClips(sourceId) {
    const names = await fs.promises.readdir(this.folder(sourceId)).catch(() => []);
    return names.filter(name => CLIP_FILE.test(name)).sort().reverse();
  }

  async sourcePath(sourceId) {
    const source = await this.getSource(sourceId);
    return path.join(this.folder(sourceId), source.file);
  }

  clipPath(sourceId, file) {
    if (!CLIP_FILE.test(String(file))) throw invalid('Unknown clip', 404);
    return path.join(this.folder(sourceId), file);
  }

  async deleteSource(sourceId) {
    await this.getSource(sourceId);
    await fs.promises.rm(this.folder(sourceId), { recursive: true, force: true });
  }

  // ----- loudness analysis -----
  async audioLevels(filePath) {
    return finding.audioLevels(filePath, this.run.bind(this));
  }

  async transcribe(sourceId, { start, duration, language = 'auto' } = {}) {
    const source = await this.getSource(sourceId);
    const settings = this.cleanSettings(source, { start, duration });
    if (!source.hasAudio) throw invalid('This video has no audio to transcribe.');
    return localTranscription.transcribe({
      sourcePath: path.join(this.folder(sourceId), source.file),
      start: settings.start,
      duration: settings.duration,
      ffmpegPath: this.ffmpegPath(),
      modelPath: this.whisperModelPath,
      command: this.whisperCommand,
      language,
      run: args => this.run(args)
    });
  }

  async analyze(sourceId, { clipSeconds = 30, maxClips = 5 } = {}) {
    const source = await this.getSource(sourceId);
    const limit = clamp(maxClips, 1, 10, 5);
    const sceneSuggestions = await this.findSceneSuggestions(source, limit);
    const replayedSuggestions = sceneSuggestions
      ? null
      : finding.findReplayedMoments(source.heatmap, source.duration, clipSeconds, limit);
    const hasReplayedSuggestions = Boolean(replayedSuggestions?.length);
    const levels = source.hasAudio
      ? await this.audioLevels(path.join(this.folder(sourceId), source.file))
      : [];
    const audioSuggestions = !sceneSuggestions && !hasReplayedSuggestions && source.hasAudio
      ? finding.findLoudMoments(levels, source.duration, clipSeconds, limit)
      : [];
    const selectedSuggestions = sceneSuggestions || (hasReplayedSuggestions ? replayedSuggestions : audioSuggestions);
    const suggestions = await this.addThumbnails(
      source,
      selectedSuggestions,
      sceneSuggestions ? null : path.join(this.folder(sourceId), source.file)
    );
    return {
      waveform: finding.downsample(levels),
      suggestions,
      method: sceneSuggestions ? 'scenes' : hasReplayedSuggestions ? 'replayed' : 'loudness',
      note: sceneSuggestions
        ? 'Using the saved scene timings from this app-made video.'
        : hasReplayedSuggestions
          ? null
          : !source.hasAudio
            ? 'This video has no sound, so pick the clip times yourself.'
            : suggestions.length ? null : 'The sound is silent, so pick the clip times yourself.'
    };
  }

  async analyzeScoreboard(sourceId, { scoreBox, maxClips = 5 } = {}) {
    const source = await this.getSource(sourceId);
    const filePath = path.join(this.folder(sourceId), source.file);
    const suggestions = await findScoreMoments({
      filePath,
      box: scoreBox,
      width: source.width,
      height: source.height,
      duration: source.duration,
      run: this.run.bind(this),
      maxClips: clamp(maxClips, 1, 10, 5)
    });
    const withThumbnails = await this.addThumbnails(source, suggestions, filePath);
    return {
      suggestions: withThumbnails,
      method: 'scoreboard',
      note: suggestions.length ? null : 'No stable score changes were found in that box.'
    };
  }

  async analyzeCameraCuts(sourceId, { clipSeconds = 30, maxClips = 5 } = {}) {
    const source = await this.getSource(sourceId);
    const duration = Number(clipSeconds);
    if (!Number.isFinite(duration) || duration < MIN_SECONDS || duration > MAX_SECONDS) {
      throw invalid(`Choose a clip length from ${MIN_SECONDS} to ${MAX_SECONDS} seconds`);
    }
    if (source.duration < duration) throw invalid('The video is shorter than the selected clip length');
    const filePath = path.join(this.folder(sourceId), source.file);
    const { stderr } = await this.run([
      '-hide_banner', '-nostats', '-i', filePath,
      '-an', '-filter:v', "select='gt(scene,0.35)',showinfo", '-f', 'null', '-'
    ]);
    const cuts = [...String(stderr || '').matchAll(/pts_time:([0-9.]+)/g)]
      .map(match => Number(match[1]))
      .filter(time => Number.isFinite(time) && time >= 0 && time <= source.duration);
    const limit = clamp(maxClips, 1, 10, 5);
    const suggestions = [];
    for (const time of cuts) {
      const start = Math.round(clamp(time - duration / 2, 0, source.duration - duration) * 100) / 100;
      if (suggestions.some(item => Math.abs(item.start - start) < duration)) continue;
      suggestions.push({
        start,
        duration,
        reason: `Camera cut near ${time.toFixed(1)} seconds.`,
        score: 100
      });
      if (suggestions.length >= limit) break;
    }
    return {
      suggestions: await this.addThumbnails(source, suggestions, filePath),
      method: 'camera-cuts',
      note: suggestions.length ? null : 'No camera cuts were detected.'
    };
  }

  getAITextService() {
    if (!this.aiTextService) this.aiTextService = new AITextService();
    return this.aiTextService;
  }

  async assertSpeechMomentsReady(sourceId) {
    const source = await this.getSource(sourceId);
    if (!source.hasAudio) throw invalid('This video has no audio to find speech moments from.', 422);
    if (!this.getAITextService().isAvailable()) {
      throw invalid('No AI text provider configured. Add an AI key before finding speech moments.', 503);
    }
    return source;
  }

  async findSpeechMoments(sourceId, { clipSeconds = 30, onProgress } = {}) {
    const source = await this.assertSpeechMomentsReady(sourceId);
    const sourcePath = path.join(this.folder(sourceId), source.file);
    const suggestions = await speechFinding.findSpeechMoments({
      sourcePath,
      sourceDuration: source.duration,
      transcriptPath: path.join(this.folder(sourceId), 'speech-transcript.json'),
      clipSeconds,
      aiTextService: this.getAITextService(),
      transcribe: ({ start, duration, language }) => localTranscription.transcribe({
        sourcePath,
        start,
        duration,
        ffmpegPath: this.ffmpegPath(),
        modelPath: this.whisperModelPath,
        command: this.whisperCommand,
        language,
        run: args => this.run(args)
      }),
      onProgress
    });
    const withThumbnails = await this.addThumbnails(source, suggestions, sourcePath);
    return {
      suggestions: withThumbnails,
      method: 'speech',
      note: withThumbnails.length ? null : 'No suitable speech moments were found. Try a different clip length.'
    };
  }

  async findSceneSuggestions(source, maxClips) {
    if (!this.db?.getPipelineOverview || !this.db?.getProductionBundle) return null;
    const sourceName = path.basename(source.name).toLowerCase();
    const productions = await this.db.getPipelineOverview(200);
    const production = productions.find(item => {
      const id = String(item.id || '').toLowerCase();
      const finalName = path.basename(String(item.assets?.finalVideo?.path || '')).toLowerCase();
      return item.hasVideo && (
        sourceName === finalName
        || (id && sourceName.startsWith(`${id}_`))
      );
    });
    if (!production) return null;
    const bundle = await this.db.getProductionBundle(production.id);
    const suggestions = findSceneMoments(bundle?.scenes || [], source.duration, maxClips);
    return suggestions.length ? suggestions : null;
  }

  async addThumbnails(source, suggestions, filePath) {
    const thumbnails = [];
    if (suggestions.length && !filePath) filePath = path.join(this.folder(source.id), source.file);
    for (const suggestion of suggestions) {
      thumbnails.push({
        ...suggestion,
        thumbnail: await rendering.frameThumbnail({ filePath, time: suggestion.start, run: this.run.bind(this) })
      });
    }
    return thumbnails;
  }

  // ----- cuts to review -----
  async findCuts(sourceId, input = {}) {
    const source = await this.getSource(sourceId);
    const { start, duration, captions } = this.cleanSettings(source, { start: input.start, duration: input.duration, captions: input.captions });
    const silences = source.hasAudio
      ? await tighten.findPauses({
        sourcePath: path.join(this.folder(sourceId), source.file),
        start,
        duration,
        run: runFFmpeg,
        ffmpegPath: this.ffmpegPath()
      })
      : [];
    const cuts = [...tighten.pauseCuts(silences, start, duration), ...tighten.fillerCuts(captions, start, duration)]
      .sort((a, b) => a.start - b.start);
    // Filler words can only be found where captions carry word timings.
    const wordsTimed = captions.some(caption => caption.wordStarts && caption.end > start && caption.start < start + duration);
    return { cuts, wordsTimed, hasAudio: source.hasAudio };
  }

  // ----- rendering -----
  cleanSettings(source, input = {}) {
    const start = Number(input.start);
    const duration = Number(input.duration);
    if (!Number.isFinite(start) || !Number.isFinite(duration)) throw invalid('Choose the clip start and length');
    if (duration < MIN_SECONDS - 0.001 || duration > MAX_SECONDS + 0.001) throw invalid(`A clip must be ${MIN_SECONDS} to ${MAX_SECONDS} seconds long`);
    if (start < 0 || start + duration > source.duration + 0.1) throw invalid('The clip goes past the end of the video');
    const captions = (Array.isArray(input.captions) ? input.captions : []).slice(0, 300)
      .map(caption => ({
        start: Number(caption?.start),
        end: Number(caption?.end),
        text: String(caption?.text || '').slice(0, 200),
        ...(Array.isArray(caption?.wordStarts) && { wordStarts: caption.wordStarts.slice(0, 100).map(Number) })
      }))
      .filter(caption => Number.isFinite(caption.start) && Number.isFinite(caption.end) && caption.end > caption.start && caption.text.trim());
    const cuts = (Array.isArray(input.cuts) ? input.cuts : []).slice(0, 200)
      .map(cut => ({ start: Number(cut?.start), end: Number(cut?.end), kind: cut?.kind === 'filler' ? 'filler' : 'pause' }))
      .filter(cut => Number.isFinite(cut.start) && Number.isFinite(cut.end) && cut.end > cut.start);
    const layout = framing.LAYOUTS.includes(input.layout) ? input.layout : 'fill';
    let faceKeyframes;
    if (input.faceKeyframes !== undefined) {
      if (!Array.isArray(input.faceKeyframes) || input.faceKeyframes.length > 40) throw invalid('Face-follow data must contain at most 40 keyframes');
      faceKeyframes = input.faceKeyframes.map(keyframe => ({
        time: keyframe?.time,
        panX: keyframe?.panX
      }));
      if (faceKeyframes.some((keyframe, index) =>
        !Number.isFinite(keyframe.time) || keyframe.time < 0 || keyframe.time > duration ||
        !Number.isFinite(keyframe.panX) || keyframe.panX < 0 || keyframe.panX > 100 ||
        (index > 0 && keyframe.time <= faceKeyframes[index - 1].time))) {
        throw invalid('Face-follow keyframes must have increasing clip times and a focus between 0 and 100');
      }
      if (faceKeyframes.length && layout !== 'fill') throw invalid('Face follow is only available with the Fill layout');
    }
    const removed = framing.mergeCuts(cuts, start, duration).reduce((total, cut) => total + cut.end - cut.start, 0);
    if (removed && duration - removed < 2) throw invalid('These cuts would remove almost the whole clip. Untick some of them.');
    return {
      start,
      duration,
      cuts,
      layout,
      panX: clamp(input.panX, 0, 100, 50),
      zoom: clamp(input.zoom, 1, 2, 1),
      banner: String(input.banner || '').slice(0, 80),
      watermark: String(input.watermark || '').slice(0, 40),
      progressBar: Boolean(input.progressBar),
      captions,
      captionStyle: CAPTION_STYLES.includes(input.captionStyle) ? input.captionStyle : 'pop',
      captionSize: clamp(input.captionSize, 40, 110, 68),
      captionY: clamp(input.captionY, 20, 88, 74),
      ...(faceKeyframes && { faceKeyframes })
    };
  }

  buildFilter(source, settings, { assFile, fontsDir }) {
    return rendering.buildFilter(source, settings, { assFile, fontsDir });
  }

  async render(sourceId, input, { onProgress } = {}) {
    const source = await this.getSource(sourceId);
    if (source.campaignId || source.campaignAssetId) throw invalid('Campaign footage must render through campaign compliance checks', 403);
    const settings = this.cleanSettings(source, input);
    const folder = this.folder(sourceId);
    return this.withSourceRenderLock(sourceId, async () => {
      const rangesPath = path.join(folder, 'clip-ranges.json');
      let ranges = [];
      try {
        ranges = JSON.parse(await fs.promises.readFile(rangesPath, 'utf8'));
        if (!Array.isArray(ranges)) throw new Error('Clip range index must contain an array');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const range = { sourceId, start: settings.start, end: settings.start + settings.duration };
      while (true) {
        const duplicate = findDuplicateRange(range, ranges, this.rangeOverlapThreshold);
        if (!duplicate) break;
        if (!duplicate.result || !CLIP_FILE.test(String(duplicate.result.file))) {
          throw new Error('Clip range index contains a duplicate without a valid rendered clip');
        }
        try {
          await fs.promises.access(this.clipPath(sourceId, duplicate.result.file));
          return { ...duplicate.result, duplicate: true };
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          ranges = ranges.filter(rangeEntry => rangeEntry !== duplicate);
        }
      }

      const result = await rendering.renderClip({
        sourceId,
        source,
        settings,
        folder,
        fontsDir: this.fontsDir,
        run: this.run.bind(this),
        onProgress
      });
      const temporaryPath = `${rangesPath}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.promises.writeFile(temporaryPath, JSON.stringify([...ranges, { ...range, result }], null, 2));
        await fs.promises.rename(temporaryPath, rangesPath);
      } finally {
        await fs.promises.rm(temporaryPath, { force: true });
      }
      return result;
    });
  }

  async withSourceRenderLock(sourceId, render) {
    const previous = this.renderLocks.get(sourceId) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    this.renderLocks.set(sourceId, current);
    await previous;
    try {
      return await render();
    } finally {
      release();
      if (this.renderLocks.get(sourceId) === current) this.renderLocks.delete(sourceId);
    }
  }

  // Files from a render that was cut off (app closed mid-way). Renders run one at a time.
  async removeLeftovers(folder) {
    return rendering.removeLeftovers(folder);
  }

  run(args, { cwd, onData } = {}) {
    return runFFmpeg(args, { cwd, onData, ffmpegPath: this.ffmpegPath() });
  }
}

module.exports = { QuickClipService, suggestWindows: finding.suggestWindows, MIN_SECONDS, MAX_SECONDS, BIN_SECONDS };
