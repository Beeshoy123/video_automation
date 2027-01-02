const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { QuickClipService } = require('../utils/quick-clip-service');
const rendering = require('../utils/clip-engine/rendering');
const {
  DEFAULT_OVERLAP_THRESHOLD,
  findDuplicateRange,
  deduplicateSourceRanges
} = require('../utils/clip-engine/source-time-ranges');

test('source range deduplication uses source identity and overlap ratio', () => {
  const prior = [
    { sourceId: 'vod-a', start: 10, end: 20 },
    { sourceId: 'vod-b', start: 10, end: 20 }
  ];
  assert.equal(DEFAULT_OVERLAP_THRESHOLD, 0.8);
  assert.equal(findDuplicateRange({ sourceId: 'vod-a', start: 11, end: 21 }, prior), prior[0]);
  assert.equal(findDuplicateRange({ sourceId: 'vod-a', start: 15, end: 25 }, prior), null);
  assert.equal(findDuplicateRange({ sourceId: 'vod-b', start: 11, end: 21 }, prior), prior[1]);
  assert.deepEqual(deduplicateSourceRanges([
    prior[0],
    { sourceId: 'vod-a', start: 11, end: 21 },
    { sourceId: 'vod-a', start: 30, end: 40 }
  ]), [prior[0], { sourceId: 'vod-a', start: 30, end: 40 }]);
  assert.equal(findDuplicateRange(
    { sourceId: 'vod-a', start: 11, end: 21 },
    prior,
    0.95
  ), null);
});

test('Quick Clip reuses an overlapping source-time render on rerun', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clip-range-dedup-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourceId = `src_${'a'.repeat(32)}`;
  const folder = path.join(root, 'data', 'clips', sourceId);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'source.json'), JSON.stringify({
    id: sourceId, file: 'source.mp4', duration: 120, width: 1280, height: 720, hasAudio: true
  }));
  const originalRender = rendering.renderClip;
  let renderCount = 0;
  rendering.renderClip = async ({ sourceId: id, settings, folder: outputFolder }) => {
    const file = `clip-${++renderCount}-abcdef.mp4`;
    await fs.writeFile(path.join(outputFolder, file), 'test clip');
    return { sourceId: id, file, start: settings.start, duration: settings.duration };
  };
  t.after(() => { rendering.renderClip = originalRender; });

  const service = new QuickClipService(root);
  const [first, repeated] = await Promise.all([
    service.render(sourceId, { start: 10, duration: 20 }),
    service.render(sourceId, { start: 11, duration: 19 })
  ]);
  assert.equal(renderCount, 1);
  assert.deepEqual(repeated, { ...first, duplicate: true });
});

test('clip renders apply EBU R128 loudness normalization with and without cuts', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clip-loudnorm-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = { file: 'source.mp4', width: 1280, height: 720, hasAudio: true };
  for (const cuts of [[], [{ start: 2, end: 3 }]]) {
    const folder = path.join(root, `render-${cuts.length}`);
    await fs.mkdir(folder);
    let args;
    await rendering.renderClip({
      sourceId: 'source',
      source,
      settings: { start: 0, duration: 10, cuts, layout: 'fill', captions: [] },
      folder,
      fontsDir: folder,
      run: async ffmpegArgs => {
        args = ffmpegArgs;
        await fs.writeFile(path.join(folder, ffmpegArgs.at(-1)), 'test output');
      }
    });
    const filter = args[args.indexOf('-filter_complex') + 1];
    assert.match(filter, /loudnorm=I=-16:TP=-1\.5:LRA=11,aresample=48000/);
    const mappedStreams = args.flatMap((argument, index) => argument === '-map' ? [args[index + 1]] : []);
    assert.ok(mappedStreams.includes('[normalized]'));
  }
});
