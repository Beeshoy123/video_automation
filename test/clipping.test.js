const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { CampaignIntakeService } = require('../utils/campaign-intake-service');
const { LocalFfmpegCampaignProvider } = require('../utils/campaign-media-provider');
const { rendering } = require('../utils/clip-engine');
const { buildAss } = require('../utils/clip-engine/captions');

const service = new CampaignIntakeService(__dirname, { mediaProvider: {} });

function assertValidWindows(proposals, duration) {
  proposals.forEach((proposal, index) => {
    assert.ok(proposal.duration >= 10 && proposal.duration <= 30, `window length ${proposal.duration}`);
    assert.ok(proposal.startSeconds + proposal.duration <= duration + 0.001, 'window inside the video');
    if (index) {
      const previous = proposals[index - 1];
      assert.ok(proposal.startSeconds >= previous.startSeconds + previous.duration - 0.001, 'windows do not overlap');
    }
  });
}

test('campaign proposals keep the API fields and enforce the 10–30 second limit', () => {
  const proposals = service.buildProposals(60, [
    { start: 5, duration: 25, reason: 'Score change near 22s.', score: 90 },
    { start: 30, duration: 30, reason: 'Score change near 52s.', score: 75 },
    { start: 50, duration: 20, reason: 'Outside video.', score: 20 },
    { start: 0, duration: 9, reason: 'Too short.', score: 10 }
  ], 'scoreboard');
  assert.deepEqual(proposals.map(proposal => proposal.startSeconds), [5, 30]);
  assert.ok(proposals.every(proposal => proposal.signals.scoreChange));
  assert.ok(proposals.every(proposal => proposal.eligible));
  assertValidWindows(proposals, 60);
});

test('campaign renderer shares clip layouts, places captions below the logo, and prints no default phrase', () => {
  const source = { width: 1920, height: 1080 };
  const filters = ['fill', 'blur', 'fit'].map(layout => rendering.buildFilter(
    source,
    { layout, duration: 20 },
    { assFile: 'captions.ass', fontsDir: 'fonts', logoInput: true }
  ));
  assert.match(filters[0], /crop=/);
  assert.match(filters[1], /gblur=sigma=11/);
  assert.match(filters[2], /pad=1080:1920/);
  assert.ok(filters.every(filter => /overlay=W-w-42:42/.test(filter)));
  assert.ok(filters.every(filter => /scale=260:180:force_original_aspect_ratio=decrease/.test(filter)));
  const ass = buildAss({ duration: 20, captionY: 75, bannerY: 30, captions: [{ start: 0, end: 20, text: 'On-screen words', y: 30 }] });
  assert.match(ass, /\\pos\(540,576\)/);
  assert.doesNotMatch(ass, /Campaign highlight/);
  assert.equal(service.buildTimedSrt([], 20), '');
});

test('campaign provider uses the shared FFmpeg helpers and propagates command failures', async () => {
  const calls = [];
  const provider = new LocalFfmpegCampaignProvider({
    ffmpegPath: 'C:\\tools\\ffmpeg.exe',
    probeMedia: async (filePath, executable) => {
      calls.push({ filePath, executable, type: 'probe' });
      return { duration: 20, audio: true, video: true, width: 1920, height: 1080 };
    },
    runFFmpeg: async (args, options) => {
      calls.push({ args, options });
      return { stdout: '', stderr: args.includes('volumedetect') ? 'max_volume: -6.0 dB' : 'pts_time:2.5' };
    }
  });
  assert.equal((await provider.probe('source.mp4')).duration, 20);
  assert.deepEqual(await provider.detectSceneChanges('source.mp4'), [2.5]);
  assert.deepEqual(await provider.detectAudioPeak('source.mp4'), { maxVolume: -6, high: true });
  assert.equal(calls[0].executable, 'C:\\tools\\ffmpeg.exe');
  assert.ok(calls.slice(1).every(call => call.options.ffmpegPath === 'C:\\tools\\ffmpeg.exe'));

  const failing = new LocalFfmpegCampaignProvider({ runFFmpeg: async () => { throw new Error('FFmpeg unavailable'); } });
  await assert.rejects(failing.detectSceneChanges('source.mp4'), /FFmpeg unavailable/);
});

function scoreFrame(value) {
  const frame = Buffer.alloc(96 * 48, 20);
  const digits = value === 1
    ? ['11111', '10001', '10001', '10001', '11111']
    : ['11110', '10001', '11110', '10001', '11110'];
  digits.forEach((row, y) => [...row].forEach((pixel, x) => {
    if (pixel === '1') {
      for (let dy = 0; dy < 6; dy += 1) {
        for (let dx = 0; dx < 6; dx += 1) frame[(8 + y * 6 + dy) * 96 + 8 + x * 6 + dx] = 220;
      }
    }
  }));
  return frame;
}

test('campaign loudness analysis uses the shared finder and 17-second lead-in', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-loudness-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const samplesPerBin = 4000;
  const pcm = Buffer.alloc(120 * samplesPerBin * 2);
  for (let bin = 0; bin < 120; bin += 1) {
    const sample = bin >= 80 && bin < 100 ? 20000 : 1000;
    for (let index = 0; index < samplesPerBin; index += 1) {
      pcm.writeInt16LE(sample, (bin * samplesPerBin + index) * 2);
    }
  }
  const local = new CampaignIntakeService(root, {
    mediaProvider: {
      probe: async () => ({ duration: 60, audio: true, video: true, width: 1280, height: 720 }),
      run: async (_args, options) => {
        options.onData(pcm.subarray(0, 7));
        options.onData(pcm.subarray(7));
        return { stdout: '', stderr: '' };
      }
    }
  });
  const campaign = await local.createCampaign({ name: 'Loudness test' });
  const asset = await local.ingest('loudness-test', {
    filename: 'source.mp4',
    sourceFolder: campaign.approvedFolder,
    buffer: Buffer.from('video bytes'),
    rightsConfirmed: true
  });
  const analysis = await local.analyze('loudness-test', asset.id, { mode: 'loudness' });
  assert.equal(analysis.mode, 'loudness');
  assert.equal(analysis.proposals.length, 1);
  assert.equal(analysis.proposals[0].startSeconds, 23);
  assert.equal(analysis.proposals[0].duration, 30);
  assert.equal(analysis.proposals[0].signals.loudness, true);
  assert.match(analysis.proposals[0].reason, /17 seconds of lead-in/);
  assertValidWindows(analysis.proposals, 60);
});

test('campaign score-change analysis validates the box and uses stable shared detections', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-scoreboard-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const frames = [];
  for (let time = 0; time <= 2; time += 0.5) frames.push(scoreFrame(1));
  for (let time = 2.5; time < 10; time += 0.5) frames.push(scoreFrame(1));
  for (let time = 10; time <= 12; time += 0.5) frames.push(scoreFrame(2));
  let streamed = false;
  const local = new CampaignIntakeService(root, {
    mediaProvider: {
      probe: async () => ({ duration: 60, audio: false, video: true, width: 1280, height: 720 }),
      run: async (_args, options) => {
        streamed = true;
        options.onData(Buffer.concat(frames));
        return { stdout: '', stderr: '' };
      }
    }
  });
  const campaign = await local.createCampaign({ name: 'Scoreboard test' });
  const asset = await local.ingest('scoreboard-test', {
    filename: 'source.mp4',
    sourceFolder: campaign.approvedFolder,
    buffer: Buffer.from('video bytes'),
    rightsConfirmed: true
  });
  await assert.rejects(
    local.analyze('scoreboard-test', asset.id, { mode: 'scoreboard' }),
    error => error.status === 400 && /score box/.test(error.message)
  );
  assert.equal(streamed, false);

  const analysis = await local.analyze('scoreboard-test', asset.id, {
    mode: 'scoreboard',
    scoreBox: { x: 0.1, y: 0.1, width: 0.4, height: 0.3 }
  });
  assert.equal(analysis.mode, 'scoreboard');
  assert.equal(analysis.proposals.length, 1);
  assert.equal(analysis.proposals[0].startSeconds, 0);
  assert.equal(analysis.proposals[0].duration, 25);
  assert.equal(analysis.proposals[0].signals.scoreChange, true);
  assert.match(analysis.proposals[0].reason, /Score change near 10.0s/);
  assertValidWindows(analysis.proposals, 60);
});

test('campaign renderer shares the engine, burns a default #ad banner, and blocks noncompliant exports', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-engine-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let renderedFilter = '';
  let renderedAss = '';
  const mediaProvider = {
    probe: async filePath => filePath.includes(`${path.sep}approved-footage${path.sep}`)
      ? { duration: 20, audio: true, video: true, width: 640, height: 360 }
      : { duration: 20, audio: true, video: true, width: 1080, height: 1920 },
    run: async (args, options) => {
      renderedFilter = args[args.indexOf('-filter_complex') + 1];
      const assName = /subtitles='([^']+)'/.exec(renderedFilter)?.[1];
      renderedAss = await fs.readFile(path.join(options.cwd, assName), 'utf8');
      await fs.writeFile(path.join(options.cwd, args.at(-1)), 'test mp4');
      return { stdout: '', stderr: '' };
    },
    describe: () => ({ id: 'test-provider' })
  };
  const local = new CampaignIntakeService(root, { mediaProvider });
  const campaign = await local.createCampaign({
    name: 'Demo',
    captionPhrase: 'Nice finish',
    requiredMention: '@brand',
    maxHashtags: 3,
    requiredPhrases: ['Display score']
  });
  const asset = await local.ingest('demo', {
    filename: 'source.mp4',
    sourceFolder: campaign.approvedFolder,
    buffer: Buffer.from('video bytes'),
    rightsConfirmed: true
  });
  await local.saveLogo('demo', { filename: 'logo.png', buffer: Buffer.from('logo bytes') });
  const postCaption = local.generateCaption(campaign, { body: 'POST ONLY WORDS', hashtags: '#One #Two' }).text;
  await assert.rejects(local.renderClip('demo', {
    assetId: asset.id, startSeconds: 0, duration: 9, postCaption
  }), /between 10 and 30 seconds/);
  await assert.rejects(local.renderClip('demo', {
    assetId: asset.id, startSeconds: 0, duration: 31, postCaption
  }), /between 10 and 30 seconds/);
  const result = await local.renderClip('demo', {
    assetId: asset.id,
    startSeconds: 0,
    duration: 20,
    postCaption,
    subtitleText: 'On screen only',
    settings: {
      layout: 'fit',
      panX: 35,
      zoom: 1.2,
      banner: '#ad Partner',
      watermark: '@channel',
      progressBar: true,
      captions: [{ start: 2, end: 5, text: 'Editor caption' }],
      cuts: []
    }
  });

  assert.equal(result.postCaption, postCaption);
  assert.equal(result.captionText, postCaption);
  assert.equal(result.subtitleText, 'On screen only');
  assert.equal(result.layout, 'fit');
  assert.equal(result.banner, '#ad Partner');
  assert.match(renderedFilter, /overlay=W-w-42:42/);
  assert.match(renderedAss, /ON.*SCREEN ONLY/);
  assert.match(renderedAss, /EDITOR.*CAPTION/);
  assert.match(renderedAss, /@channel/);
  assert.match(renderedAss, /DISPLAY.*SCORE/);
  assert.doesNotMatch(renderedAss, /POST ONLY WORDS|Campaign highlight/);
  assert.match(renderedAss, /\\pos\(540,1440\)/);
  assert.match(renderedAss, /\\pos\(540,576\)/);
  const checks = await local.complianceChecks(campaign, result);
  assert.deepEqual(checks.filter(check => !check.passed).map(check => check.id), []);

  const defaultBannerResult = await local.renderClip('demo', {
    assetId: asset.id,
    startSeconds: 0,
    duration: 20,
    postCaption,
    settings: { banner: '' }
  });
  assert.equal(defaultBannerResult.banner, '#ad');
  assert.match(renderedAss, /#AD/);

  const manifestPath = path.resolve(root, result.outputPath) + '.json';
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.banner = '';
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  const failedReview = await local.reviewPackage('demo', { outputPath: result.outputPath });
  assert.equal(failedReview.passed, false);
  assert.equal(failedReview.checks.find(check => check.id === 'ad_banner').passed, false);
  await assert.rejects(
    local.exportPackage('demo', { outputPath: result.outputPath }),
    error => error.code === 'CAMPAIGN_COMPLIANCE_BLOCKED'
  );
});

test('campaign editor refuses missing rights confirmation or logo', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-editor-gate-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const local = new CampaignIntakeService(root, {
    mediaProvider: { probe: async () => ({ duration: 20, audio: true, video: true, width: 640, height: 360 }) }
  });
  const campaign = await local.createCampaign({ name: 'Editor gate' });
  const asset = await local.ingest('editor-gate', {
    filename: 'source.mp4',
    sourceFolder: campaign.approvedFolder,
    buffer: Buffer.from('video bytes'),
    rightsConfirmed: true
  });
  await assert.rejects(local.editorSource('editor-gate', asset.id), /official campaign logo/);
  await local.saveLogo('editor-gate', { filename: 'logo.png', buffer: Buffer.from('logo bytes') });
  const intake = await local.listAssets('editor-gate');
  intake.assets[0].rightsConfirmed = false;
  intake.assets[0].rightsConfirmedAt = null;
  await fs.writeFile(local.manifestPath('editor-gate'), JSON.stringify(intake));
  await assert.rejects(local.editorSource('editor-gate', asset.id), /Confirm that you have the rights/);
});

test('campaign paths saved on Windows are read with forward slashes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clip-paths-'));
  try {
    await fs.mkdir(path.join(root, 'data', 'campaigns'), { recursive: true });
    await fs.writeFile(path.join(root, 'data', 'campaigns', 'campaigns.json'), JSON.stringify({
      activeCampaignId: 'demo',
      campaigns: [{ id: 'demo', name: 'Demo', approvedFolder: 'data\\campaigns\\demo\\approved-footage', allowedExtensions: ['.mp4'] }]
    }));
    const local = new CampaignIntakeService(root, { mediaProvider: {} });
    const { campaigns } = await local.listCampaigns();
    assert.equal(campaigns[0].approvedFolder, 'data/campaigns/demo/approved-footage');
    await assert.rejects(local.ingest('demo', { filename: 'a.mp4', sourceFolder: 'data\\campaigns\\demo\\approved-footage', buffer: Buffer.from('x') }), /Confirm that you have the rights/);
    const asset = await local.ingest('demo', {
      filename: 'a.mp4',
      sourceFolder: 'data\\campaigns\\demo\\approved-footage',
      stream: Readable.from([Buffer.from('video bytes')]),
      rightsConfirmed: true
    });
    assert.ok(!asset.path.includes('\\'));
    assert.equal(asset.rightsConfirmed, true);
    assert.ok(asset.rightsConfirmedAt);
    await fs.access(local.resolveAssetPath(asset));
    const legacyPath = path.join(root, 'data', 'campaigns', 'demo', 'approved-footage', 'legacy.mp4');
    await fs.writeFile(legacyPath, 'legacy video');
    const legacy = {
      id: 'legacy-source',
      campaignId: 'demo',
      filename: 'legacy.mp4',
      path: 'data/campaigns/demo/approved-footage/legacy.mp4',
      sourceFolder: 'data/campaigns/demo/approved-footage',
      sha256: 'legacy',
      provenance: { origin: 'user upload' }
    };
    const manifestPath = local.manifestPath('demo');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    manifest.assets.push(legacy);
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
    const confirmedLegacy = await local.confirmAssetRights('demo', legacy.id, true);
    assert.equal(confirmedLegacy.rightsConfirmed, true);
    assert.ok(confirmedLegacy.rightsConfirmedAt);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
