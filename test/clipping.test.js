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

test('highlight suggestions cover a long video, not only its last 30 seconds', () => {
  const cuts = Array.from({ length: 89 }, (_, index) => (index + 1) * 40);
  const proposals = service.buildProposals(3600, cuts, null);
  assert.equal(proposals.length, 20);
  assert.equal(proposals[0].startSeconds, 40);
  assert.ok(proposals.at(-1).startSeconds > 3000);
  assert.ok(proposals.every(proposal => proposal.signals.sceneChange));
  assertValidWindows(proposals, 3600);
});

test('highlight suggestions handle short videos and cuts near the end', () => {
  assert.deepEqual(service.buildProposals(8, [], null), []);
  assert.equal(service.buildProposals(3600, [], null).length, 0);
  assertValidWindows(service.buildProposals(95, [40, 80, 92, 94], null), 95);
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

test('campaign analysis uses camera cuts only and never uses loudness to propose moments', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-cuts-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let audioAnalysisCalled = false;
  const local = new CampaignIntakeService(root, {
    mediaProvider: {
      probe: async () => ({ duration: 60, audio: true, video: true, width: 1280, height: 720 }),
      detectSceneChanges: async () => [15, 45],
      detectAudioPeak: async () => { audioAnalysisCalled = true; return { high: true }; }
    }
  });
  const campaign = await local.createCampaign({ name: 'Cuts only' });
  const asset = await local.ingest('cuts-only', {
    filename: 'source.mp4',
    sourceFolder: campaign.approvedFolder,
    buffer: Buffer.from('video bytes'),
    rightsConfirmed: true
  });
  const analysis = await local.analyze('cuts-only', asset.id);
  assert.deepEqual(analysis.proposals.map(proposal => proposal.startSeconds), [15, 45]);
  assert.ok(analysis.proposals.every(proposal => proposal.reason.startsWith('Camera cut')));
  assert.equal(audioAnalysisCalled, false);
});

test('campaign renders through the shared engine and keeps post captions separate from video subtitles', async t => {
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
  const result = await local.renderClip('demo', {
    assetId: asset.id,
    startSeconds: 0,
    duration: 20,
    postCaption,
    subtitleText: 'On screen only',
    layout: 'fit'
  });

  assert.equal(result.postCaption, postCaption);
  assert.equal(result.captionText, postCaption);
  assert.equal(result.subtitleText, 'On screen only');
  assert.equal(result.layout, 'fit');
  assert.match(renderedFilter, /overlay=W-w-42:42/);
  assert.match(renderedAss, /ON SCREEN ONLY/);
  assert.match(renderedAss, /DISPLAY SCORE/);
  assert.doesNotMatch(renderedAss, /POST ONLY WORDS|Campaign highlight/);
  assert.match(renderedAss, /\\pos\(540,1440\)/);
  assert.match(renderedAss, /\\pos\(540,576\)/);
  const checks = await local.complianceChecks(campaign, result);
  assert.deepEqual(checks.filter(check => !check.passed).map(check => check.id), []);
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
