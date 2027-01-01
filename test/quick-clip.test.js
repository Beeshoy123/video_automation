const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Readable } = require('node:stream');
const express = require('express');
const { QuickClipService, suggestWindows } = require('../utils/quick-clip-service');
const { buildAss } = require('../utils/clip-captions');
const { parseMediaInfo, getFFmpegPath } = require('../utils/ffmpeg');
const geometry = require('../dashboard/clip-geometry');
const { registerClipRoutes } = require('../routes/clip-routes');
const { findStableChanges, scoreChangeSuggestions, findScoreMoments, validateBox } = require('../utils/clip-engine/scoreboard-finding');
const { findSceneMoments } = require('../utils/clip-engine/scene-finding');
const { findReplayedMoments } = require('../utils/clip-engine/finding');
const { parseWhisperOutput, parseSilences, transcribe } = require('../utils/clip-engine/transcription');
const { mergeCuts, tightenCaptions } = require('../utils/clip-engine/framing');
const clipRendering = require('../utils/clip-engine/rendering');
const { pauseCuts, fillerCuts } = require('../utils/clip-engine/tighten');
const { runFFmpeg } = require('../utils/ffmpeg');

const ffmpeg = fs.existsSync(getFFmpegPath()) ? getFFmpegPath() : 'ffmpeg';

test('9:16 framing fills, fits and pans', () => {
  const fill = geometry.frame(1280, 720, { layout: 'fill', panX: 100 });
  assert.equal(fill.height, 1920);
  assert.equal(fill.cropWidth, 1080);
  assert.equal(fill.cropX, fill.width - 1080);
  const fit = geometry.frame(1280, 720, { layout: 'fit' });
  assert.equal(fit.width, 1080);
  assert.ok(fit.height < 1920 && fit.padY > 0);
  assert.equal(fit.canPan, false);
});

test('face-follow pan interpolates and cut times collapse onto the kept timeline', () => {
  const keyframes = [{ time: 0, panX: 10 }, { time: 4, panX: 90 }];
  assert.equal(geometry.interpolatePanX(keyframes, -1), 10);
  assert.equal(geometry.interpolatePanX(keyframes, 2), 50);
  assert.equal(geometry.interpolatePanX(keyframes, 8), 90);
  assert.deepEqual(geometry.remapPanKeyframes([
    { time: 0, panX: 10 }, { time: 2, panX: 30 }, { time: 3, panX: 50 }, { time: 5, panX: 90 }
  ], 10, [{ start: 12, end: 14 }]), [
    { time: 0, panX: 10 }, { time: 2, panX: 50 }, { time: 3, panX: 90 }
  ]);
});

test('face-follow settings validate keyframes and FFmpeg uses a flat time-based crop expression', () => {
  const quickClips = new QuickClipService(os.tmpdir());
  const source = { duration: 30 };
  const valid = quickClips.cleanSettings(source, {
    start: 0, duration: 10, faceKeyframes: [{ time: 0, panX: 20 }, { time: 8, panX: 80 }]
  });
  assert.deepEqual(valid.faceKeyframes, [{ time: 0, panX: 20 }, { time: 8, panX: 80 }]);
  assert.throws(() => quickClips.cleanSettings(source, {
    start: 0, duration: 10, faceKeyframes: [{ time: 2, panX: 20 }, { time: 1, panX: 80 }]
  }), /increasing clip times/);
  assert.throws(() => quickClips.cleanSettings(source, {
    start: 0, duration: 10, layout: 'fit', faceKeyframes: [{ time: 0, panX: 20 }]
  }), /Fill layout/);
  assert.throws(() => quickClips.cleanSettings(source, {
    start: 0, duration: 10, faceKeyframes: Array.from({ length: 41 }, (_unused, time) => ({ time, panX: 50 }))
  }), /at most 40/);
  assert.throws(() => quickClips.cleanSettings(source, {
    start: 0, duration: 10, faceKeyframes: [{ time: 0, panX: 101 }]
  }), /between 0 and 100/);

  const filter = clipRendering.buildFilter({ width: 1280, height: 720 }, {
    layout: 'fill', zoom: 1, panX: 50, faceKeyframes: [{ time: 0, panX: 20 }, { time: 2, panX: 80 }],
    duration: 5, progressBar: false, captions: [], captionStyle: 'outline', captionSize: 68, captionY: 74
  }, { assFile: 'captions.ass', fontsDir: 'fonts' });
  assert.match(filter, /clip\(\(t-0\.000\)\/2\.000\\,0\\,1\)/);
  assert.doesNotMatch(filter, /if\(/);
});

test('FFmpeg renders a clip with moving face-follow keyframes', async t => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'face-follow-render-'));
  try {
    try {
      execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' });
    } catch (_error) {
      t.skip('FFmpeg is not installed');
      return;
    }
    execFileSync(ffmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
      '-t', '5', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', path.join(directory, 'source.mp4')
    ], { stdio: 'ignore' });
    const result = await clipRendering.renderClip({
      sourceId: 'src_face_follow',
      source: { file: 'source.mp4', width: 1280, height: 720, hasAudio: false },
      settings: {
        start: 0, duration: 5, cuts: [], layout: 'fill', zoom: 1, panX: 50,
        faceKeyframes: [{ time: 0, panX: 15 }, { time: 2.5, panX: 85 }, { time: 5, panX: 40 }],
        banner: '', watermark: '', progressBar: false, captions: [],
        captionStyle: 'outline', captionSize: 68, captionY: 74
      },
      folder: directory,
      fontsDir: path.join(__dirname, '..', 'dashboard', 'fonts'),
      run: (args, options) => runFFmpeg(args, { ...options, ffmpegPath: ffmpeg })
    });
    assert.ok(fs.existsSync(path.join(directory, result.file)));
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
});

test('loud moments do not overlap and skip silence', () => {
  const levels = Array(150).fill(0.001);
  levels.fill(0.5, 40, 60);
  levels.fill(0.3, 100, 120);
  const windows = suggestWindows(levels, 75, 10, 5);
  assert.deepEqual(windows.map(window => window.start), [14.33, 44.33]);
  assert.equal(windows[0].reason.includes('6 seconds of lead-in'), true);
  assert.equal(typeof windows[0].score, 'number');
  assert.deepEqual(suggestWindows(Array(150).fill(0), 75, 10, 5), []);
});

test('replayed moments choose high-value non-overlapping clips after the first 10 seconds', () => {
  const heatmap = [
    { start_time: 0, end_time: 20, value: 1 },
    { start_time: 20, end_time: 35, value: 0.2 },
    { start_time: 35, end_time: 55, value: 0.9 },
    { start_time: 55, end_time: 75, value: 0.1 },
    { start_time: 75, end_time: 95, value: 0.8 }
  ];
  const windows = findReplayedMoments(heatmap, 100, 15, 5);
  assert.deepEqual(windows.map(window => window.start), [35, 75, 10, 55]);
  assert.ok(windows.every(window => window.start >= 10 && window.duration === 15));
  assert.ok(windows.every(window => typeof window.score === 'number' && typeof window.loudness === 'number'));
  assert.deepEqual(findReplayedMoments([], 100, 15), []);
});

test('Quick Clip chooses saved scenes before replayed moments and replayed moments before loudness', async () => {
  const quickClips = new QuickClipService(os.tmpdir());
  const source = {
    id: 'src_00000000000000000000000000000000',
    file: 'source.mp4',
    duration: 100,
    hasAudio: true,
    heatmap: [{ start_time: 45, end_time: 60, value: 0.9 }]
  };
  quickClips.getSource = async () => source;
  quickClips.findSceneSuggestions = async () => null;
  quickClips.audioLevels = async () => {
    const levels = Array(200).fill(0.001);
    levels[100] = 0.8;
    return levels;
  };
  quickClips.addThumbnails = async (_source, suggestions) => suggestions;

  const replayed = await quickClips.analyze(source.id, { clipSeconds: 15 });
  assert.equal(replayed.method, 'replayed');
  assert.equal(replayed.note, null);
  assert.match(replayed.suggestions[0].reason, /YouTube replay peak/);

  quickClips.findSceneSuggestions = async () => [{ start: 5, duration: 15, reason: 'Saved scene', score: 100 }];
  const scenes = await quickClips.analyze(source.id, { clipSeconds: 15 });
  assert.equal(scenes.method, 'scenes');
  assert.equal(scenes.suggestions[0].reason, 'Saved scene');
});

test('camera-cut finder returns non-overlapping moments through the shared clip service', async () => {
  const quickClips = new QuickClipService(os.tmpdir());
  const sourceId = `src_${'1'.repeat(32)}`;
  quickClips.getSource = async () => ({ id: sourceId, file: 'source.mp4', duration: 90 });
  quickClips.run = async () => ({ stderr: 'pts_time:20.0\\npts_time:42.5\\npts_time:44.0' });
  quickClips.addThumbnails = async (_source, suggestions) => suggestions;
  const result = await quickClips.analyzeCameraCuts(sourceId, { clipSeconds: 20, maxClips: 5 });
  assert.equal(result.method, 'camera-cuts');
  assert.deepEqual(result.suggestions.map(item => item.start), [10, 32.5]);
  assert.match(result.suggestions[0].reason, /Camera cut/);
});

test('campaign editor references are linked and cannot use the free render route', async t => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'campaign-editor-source-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const approvedVideo = path.join(root, 'approved.mp4');
  await fs.promises.writeFile(approvedVideo, 'approved source');
  const quickClips = new QuickClipService(root);
  quickClips.probe = async () => ({ duration: 20, video: true, audio: true, width: 640, height: 360 });
  const source = await quickClips.registerReference(approvedVideo, 'approved.mp4', {
    campaignId: 'launch', assetId: 'campaign_source_1'
  });
  assert.equal(source.campaignAssetId, 'campaign_source_1');
  assert.equal((await fs.promises.lstat(await quickClips.sourcePath(source.id))).isSymbolicLink(), true);
  await assert.rejects(quickClips.render(source.id, { start: 0, duration: 10 }), /campaign compliance checks/);
});

test('Whisper speech timestamps become editable clip-time captions', () => {
  assert.deepEqual(parseWhisperOutput(JSON.stringify({
    transcription: [
      { offsets: { from: 500, to: 1500 }, text: 'مرحبا بالعالم كيف حالك اليوم صباح الخير' },
      { offsets: { from: 1500, to: 1500 }, text: 'ignored' },
      { offsets: { from: 1600, to: 2600 }, text: '  hello world one two three four five six  ' }
    ]
  }), 12, 5), [
    { start: 12.5, end: 13.357, text: 'مرحبا بالعالم كيف حالك اليوم صباح' },
    { start: 13.357, end: 13.5, text: 'الخير' },
    { start: 13.6, end: 14.35, text: 'hello world one two three four' },
    { start: 14.35, end: 14.6, text: 'five six' }
  ]);
  assert.deepEqual(parseWhisperOutput({ transcription: [] }, 0, 5), []);
});

test('word highlights follow the speech timings from Whisper', () => {
  const token = (text, from) => ({ text, offsets: { from, to: from + 100 } });
  const [caption] = parseWhisperOutput({ transcription: [{
    offsets: { from: 0, to: 4000 },
    text: ' Hello, big world.',
    tokens: [token('[_BEG_]', 0), token(' Hel', 500), token('lo', 700), token(',', 900), token(' big', 2500), token(' world', 3000), token('.', 3400), token('[_TT_200]', 4000)]
  }] }, 10, 5);
  assert.deepEqual(caption, { start: 10.5, end: 14, text: 'Hello, big world.', wordStarts: [10.5, 12.5, 13] });

  const highlightTimes = (captions, startSeconds = 10) => buildAss({ captions, startSeconds, duration: 5 })
    .split('\n').filter(line => line.startsWith('Dialogue')).map(line => line.split(',')[1]);
  assert.deepEqual(highlightTimes([caption]), ['0:00:00.50', '0:00:02.50', '0:00:03.00']);
  // The clip starts after the first word: that word is left out, the others stay on time.
  assert.deepEqual(highlightTimes([caption], 13), ['0:00:00.00']);
  // A different number of words no longer matches the speech, so the line is shared evenly.
  assert.deepEqual(highlightTimes([{ ...caption, text: 'Hello world' }]), ['0:00:00.50', '0:00:02.25']);

  // Tokens that don't match the words keep the old, untimed captions.
  assert.deepEqual(parseWhisperOutput({ transcription: [
    { offsets: { from: 0, to: 1000 }, text: 'two words', tokens: [token(' twowords', 100)] }
  ] }, 0, 5), [{ start: 0, end: 1, text: 'two words' }]);
});

test('local transcription explains when the multilingual model is not installed', async () => {
  const missingModel = path.join(os.tmpdir(), `missing-whisper-${process.pid}.bin`);
  await assert.rejects(
    transcribe({ sourcePath: 'unused.mp4', start: 0, duration: 5, modelPath: missingModel }),
    error => error.status === 503 && /WHISPER_MODEL_PATH/.test(error.message)
  );
});

test('loud moments stay inside clips from 5 to 60 seconds', () => {
  const levels = Array(240).fill(0.001);
  levels[100] = 0.8;
  for (const clipSeconds of [5, 15, 30, 45, 60]) {
    const [window] = suggestWindows(levels, 120, clipSeconds, 1);
    const peakTime = 50;
    assert.ok(window.start <= peakTime && peakTime < window.start + window.duration,
      `${peakTime}s should be inside the ${clipSeconds}s clip`);
  }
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

test('scoreboard finder accepts a stable change and ignores a brief change or hidden scoreboard', () => {
  const stableFrames = [];
  for (let time = 0; time <= 2; time += 0.5) stableFrames.push({ time, pixels: scoreFrame(1) });
  for (let time = 10; time <= 12; time += 0.5) stableFrames.push({ time, pixels: scoreFrame(2) });
  assert.deepEqual(findStableChanges(stableFrames).map(change => change.time), [10]);

  const transientFrames = stableFrames.slice(0, 5);
  for (let time = 10; time <= 11.5; time += 0.5) transientFrames.push({ time, pixels: scoreFrame(2) });
  for (let time = 12; time <= 14; time += 0.5) transientFrames.push({ time, pixels: scoreFrame(1) });
  transientFrames.push({ time: 15, pixels: Buffer.alloc(96 * 48) });
  assert.deepEqual(findStableChanges(transientFrames), []);
});

test('scoreboard suggestions include the 17-second lead-in and validate a source-coordinate box', () => {
  assert.deepEqual(scoreChangeSuggestions([{ time: 74, score: 88 }], 100), [
    { start: 57, duration: 25, reason: 'Score change near 74.0s.', score: 88 }
  ]);
  assert.deepEqual(validateBox({ x: 0.25, y: 0.1, width: 0.2, height: 0.2 }, 1000, 500), {
    x: 250, y: 50, width: 200, height: 100
  });
  assert.throws(() => validateBox({ x: 0.9, y: 0.1, width: 0.2, height: 0.2 }, 1000, 500), /inside the video/);
});

test('scoreboard finder assembles streamed raw frames without buffering the video', async () => {
  const frames = [];
  for (let time = 0; time <= 2; time += 0.5) frames.push(scoreFrame(1));
  for (let time = 10; time <= 12; time += 0.5) frames.push(scoreFrame(2));
  const argsSeen = [];
  const suggestions = await findScoreMoments({
    filePath: 'source.mp4',
    box: { x: 0.1, y: 0.1, width: 0.4, height: 0.3 },
    width: 1000,
    height: 500,
    duration: 100,
    run: async (args, { onData }) => {
      argsSeen.push(args.join(' '));
      const bytes = Buffer.concat(frames);
      for (let offset = 0; offset < bytes.length; offset += 333) onData(bytes.subarray(offset, offset + 333));
    }
  });
  assert.equal(suggestions[0].start, 0); // Lead-in is clamped at the start of this short fixture.
  assert.match(argsSeen[0], /crop=400:150:100:50/);
});

test('app scene timings become short suggestions and combine adjacent short scenes', () => {
  const suggestions = findSceneMoments([
    { position: 0, label: 'Opening', duration: 3 },
    { position: 1, label: 'Setup', duration: 4 },
    { position: 2, label: 'Payoff', duration: 12 }
  ], 19);
  assert.deepEqual(suggestions.map(item => [item.start, item.duration]), [[0, 7], [7, 12]]);
  assert.match(suggestions[0].reason, /Opening, Setup/);
});

test('Quick Clip reuses saved scenes when the imported filename belongs to an app-made video', async () => {
  const quickClips = new QuickClipService(os.tmpdir(), {
    db: {
      getPipelineOverview: async () => [{
        id: 'prod_demo',
        hasVideo: true,
        assets: { finalVideo: { path: 'C:\\videos\\prod_demo_final.mp4' } }
      }],
      getProductionBundle: async id => ({
        id,
        scenes: [{ position: 0, label: 'Opening', duration: 8 }]
      })
    }
  });
  const suggestions = await quickClips.findSceneSuggestions({ name: 'prod_demo_final.mp4', duration: 8 }, 5);
  assert.equal(suggestions[0].start, 0);
  assert.equal(suggestions[0].duration, 8);
  assert.equal(suggestions[0].reason, 'Scene: Opening');
});

test('captions move to clip time and cannot inject subtitle commands', () => {
  const ass = buildAss({ startSeconds: 20, duration: 10, captionStyle: 'outline', captions: [{ start: 21, end: 23, text: 'hi {\\pos(0,0)}' }, { start: 40, end: 41, text: 'outside' }] });
  assert.match(ass, /Dialogue: 0,0:00:01\.00,0:00:03\.00,Caption/);
  assert.ok(!ass.includes('{\\POS(0,0)}') && !ass.includes('OUTSIDE'));
});

test('video details are read from FFmpeg, including phone rotation', () => {
  const info = parseMediaInfo([
    '  Duration: 00:01:15.50, start: 0.000000',
    '  Stream #0:0: Video: h264 (avc1 / 0x31637661), yuv420p, 1920x1080 [SAR 1:1 DAR 16:9], 30 fps',
    '      displaymatrix: rotation of -90.00 degrees',
    '  Stream #0:1: Audio: aac, 48000 Hz'
  ].join('\n'));
  assert.deepEqual(info, { duration: 75.5, audio: true, video: true, width: 1080, height: 1920 });
});

test('upload, find a moment and render a vertical MP4 through the API', { timeout: 120000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-clip-'));
  const input = path.join(root, 'in.mp4');
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', input]);
  const whisperScript = path.join(root, 'fake-whisper.js');
  const modelPath = path.join(root, 'fake-model.bin');
  fs.writeFileSync(modelPath, 'test model');
  fs.writeFileSync(whisperScript, `const fs = require('fs');
const args = process.argv.slice(2);
const language = args[args.indexOf('-l') + 1];
if (!args.includes('-l') || !['auto', 'ar'].includes(language)) process.exit(1);
const output = args[args.indexOf('-of') + 1] + '.json';
fs.writeFileSync(output, JSON.stringify({ transcription: [{ offsets: { from: 500, to: 1500 }, text: language === 'ar' ? 'مرحبا بالعالم' : 'hello world' }] }));`);
  const quickClips = new QuickClipService(root, {
    whisperCommand: [process.execPath, whisperScript],
    whisperModelPath: modelPath
  });
  const app = express();
  app.use(express.json());
  registerClipRoutes({ app, quickClips, requireAPIKey: () => (_req, _res, next) => next() });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}/api/clips`;
  const call = async (url, method = 'GET', body) => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };

  const source = await quickClips.saveUpload(Readable.from(fs.readFileSync(input)), 'فيديو.mp4');
  assert.equal(source.width, 640);
  assert.equal(source.hasAudio, true);
  await assert.rejects(quickClips.saveUpload(Readable.from('x'), 'notes.txt'), /MP4/);
  await assert.rejects(quickClips.saveUpload(Readable.from('not a video'), 'bad.mp4'));
  assert.equal((await quickClips.listSources()).length, 1, 'failed uploads leave nothing behind');

  const analysis = await call(`/sources/${source.id}/analyze`, 'POST', { clipSeconds: 5 });
  assert.equal(analysis.status, 200);
  assert.ok(analysis.data.suggestions.length >= 1);
  assert.match(analysis.data.suggestions[0].thumbnail, /^data:image\/jpeg;base64,/);
  assert.equal(analysis.data.suggestions[0].duration, 5);
  assert.equal(analysis.data.method, 'loudness');
  const automaticTranscription = await call(`/sources/${source.id}/transcribe`, 'POST', { start: 1, duration: 5, language: 'auto' });
  assert.equal(automaticTranscription.status, 200);
  assert.deepEqual(automaticTranscription.data.captions, [{ start: 1.5, end: 2.5, text: 'hello world' }]);
  const arabicTranscription = await call(`/sources/${source.id}/transcribe`, 'POST', { start: 1, duration: 5, language: 'ar' });
  assert.equal(arabicTranscription.status, 200);
  assert.deepEqual(arabicTranscription.data.captions, [{ start: 1.5, end: 2.5, text: 'مرحبا بالعالم' }]);
  assert.equal((await call(`/sources/${source.id}/render`, 'POST', { start: 5, duration: 20 })).status, 400);
  assert.equal((await call('/sources/..%2F..%2Fetc/analyze', 'POST', {})).status, 404);

  const queued = await call(`/sources/${source.id}/render`, 'POST', {
    start: 1, duration: 5, layout: 'blur', banner: 'Wait', watermark: '@me', progressBar: true,
    captions: [{ start: 1, end: 3, text: 'two words' }]
  });
  assert.equal(queued.status, 202);
  let job = queued.data.job;
  while (job.status === 'queued' || job.status === 'rendering') {
    await new Promise(resolve => setTimeout(resolve, 250));
    job = (await call(`/jobs/${job.id}`)).data.job;
  }
  assert.equal(job.status, 'done', job.error);
  const output = await quickClips.probe(quickClips.clipPath(source.id, job.result.file));
  assert.deepEqual([output.width, output.height, output.audio], [1080, 1920, true]);
  assert.ok(Math.abs(output.duration - 5) < 0.2);
});

test('Arabic text is exported in the bundled font, Latin text is not changed', () => {
  const arabic = buildAss({ duration: 5, captionSize: 68, captions: [{ start: 0, end: 2, text: 'مرحبا' }], banner: 'أهلا' });
  assert.equal(arabic.split('{\\fnNoto Sans Arabic').length, 3);
  assert.ok(!buildAss({ duration: 5, captions: [{ start: 0, end: 2, text: 'hello' }], banner: 'Hi' }).includes('\\fn'));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'dashboard', 'fonts', geometry.FONTS.arabic.file)));
});

test('a clip is only listed once it is finished', { timeout: 60000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-clip-part-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'in.mp4');
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', input]);
  const quickClips = new QuickClipService(root);
  const source = await quickClips.saveUpload(Readable.from(fs.readFileSync(input)), 'in.mp4');
  const leftover = path.join(quickClips.folder(source.id), 'clip-1-abcdef.part.mp4');
  fs.writeFileSync(leftover, 'cut off');
  const run = quickClips.run.bind(quickClips);
  let during;
  quickClips.run = async (args, options) => {
    await run(args, options);
    during = await quickClips.listClips(source.id); // the file is written but not yet renamed
  };
  const result = await quickClips.render(source.id, { start: 0, duration: 5 });
  assert.deepEqual(during, []);
  assert.deepEqual(await quickClips.listClips(source.id), [result.file]);
  assert.ok(!fs.existsSync(leftover), 'files from an interrupted render are cleared');
});

test('captions wait for speech when Whisper starts a sentence during a pause', () => {
  const silences = parseSilences('[silencedetect @ 0x1] silence_start: 3\n[silencedetect @ 0x1] silence_end: 6 | silence_duration: 3');
  assert.deepEqual(silences, [[3, 6]]);
  const output = { transcription: [{ offsets: { from: 3000, to: 9000 }, text: ' After the pause', tokens: [
    { text: ' After', offsets: { from: 3000 } }, { text: ' the', offsets: { from: 5000 } }, { text: ' pause', offsets: { from: 7000 } }
  ] }] };
  const [line] = parseWhisperOutput(output, 10, 20, silences);
  assert.equal(line.start, 16);
  assert.deepEqual(line.wordStarts, [16, 17, 18]);
  assert.equal(parseWhisperOutput(output, 10, 20)[0].start, 13);
});

test('cuts merge onto the frame grid, and captions move with them without the cut "um"', () => {
  const merged = mergeCuts([{ start: 14, end: 15 }, { start: 11, end: 12 }, { start: 12.05, end: 13 }, { start: 90, end: 91 }], 10, 10);
  assert.deepEqual(merged, [{ start: 11, end: 13 }, { start: 14, end: 15 }]);
  const captions = [{ start: 10, end: 17, text: 'so um we go', wordStarts: [10, 13.2, 15.5, 16] }];
  const cuts = [{ start: 13.2, end: 14, kind: 'filler' }];
  const [line] = tightenCaptions(captions, cuts, mergeCuts(cuts, 10, 10));
  assert.equal(line.text, 'so we go');
  assert.equal(line.wordStarts.length, 3);
  assert.ok(Math.abs(line.end - 16.2) < 0.01);
  assert.equal(tightenCaptions(captions, [{ start: 13.2, end: 14, kind: 'pause' }], [])[0].text, 'so um we go', 'a pause never removes words');
});

test('cuts are proposed for long pauses and timed filler sounds only', () => {
  assert.deepEqual(pauseCuts([[0, 1], [3, 3.5], [5, 7], [9, 10]], 20, 10).map(cut => [cut.start, cut.end]), [[20, 20.85], [25.15, 26.85], [29.15, 30]]);
  const words = { start: 21, end: 25, text: 'Um, I like it أممم', wordStarts: [21, 21.6, 22, 22.4, 23] };
  assert.deepEqual(fillerCuts([words], 20, 10).map(cut => [cut.label, cut.start, cut.end]), [['Um', 21, 21.6], ['أممم', 23, 24.2]]);
  assert.deepEqual(fillerCuts([{ start: 21, end: 25, text: 'um hello' }], 20, 10), [], 'no timings, no guessing');
});

test('a clip with pauses is cut and exported shorter, with picture and sound together', { timeout: 120000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-clip-cuts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'in.mp4');
  // Sound for 0-3 s and 6-9 s; silent for 3-6 s and 9-12 s.
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-af', "volume='if(between(t,0,3)+between(t,6,9),1,0)':eval=frame", '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', input]);
  const quickClips = new QuickClipService(root);
  const source = await quickClips.saveUpload(Readable.from(fs.readFileSync(input)), 'talk.mp4');
  const { cuts } = await quickClips.findCuts(source.id, { start: 0, duration: 12 });
  assert.equal(cuts.length, 2);
  assert.ok(Math.abs(cuts[0].start - 3.15) < 0.1 && Math.abs(cuts[0].end - 5.85) < 0.1);
  assert.ok(Math.abs(cuts[1].start - 9.15) < 0.1 && Math.abs(cuts[1].end - 12) < 0.1, 'silence at the end is found');

  for (const layout of ['fill', 'blur']) {
    const result = await quickClips.render(source.id, { start: 0, duration: 12, layout, progressBar: true, cuts });
    assert.ok(Math.abs(result.duration - 6.45) < 0.15);
    const file = quickClips.clipPath(source.id, result.file);
    const media = await quickClips.probe(file);
    assert.ok(Math.abs(media.duration - result.duration) < 0.15, `expected ${result.duration}, got ${media.duration}`);
    assert.equal(media.audio, true);
    const left = await quickClips.findCuts(source.id, { start: 0, duration: 6 });
    assert.ok(left.cuts.length, 'the source is left as it was');
    const { stderr } = await runFFmpeg(['-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=noise=-35dB:d=0.6', '-f', 'null', '-'], { ffmpegPath: ffmpeg });
    assert.ok(!/silence_start/.test(stderr), 'no long pause is left in the exported sound');
  }
  await assert.rejects(quickClips.render(source.id, { start: 0, duration: 12, cuts: [{ start: 0, end: 11.5 }] }), /almost the whole clip/);
});
