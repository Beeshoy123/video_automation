const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ShortsRepurposingService } = require('../utils/shorts-repurposing-service');

function createService(root, layout, runFFmpeg) {
  const clip = {
    id: `short-${layout}`,
    productionId: 'production-1',
    sourceSceneIds: ['scene-1'],
    startSeconds: 42,
    duration: 12,
    layout,
    status: 'proposed',
    description: 'Short description',
    tags: []
  };
  const bundle = {
    assets: { finalVideo: { path: path.join(root, 'source.mp4'), simulated: false } },
    scenes: [{ id: 'scene-1', scriptText: 'A useful excerpt from the source.' }]
  };
  const db = {
    async getProductionBundle() { return bundle; },
    async getShortClip() { return clip; },
    async updateShortClip(_clipId, changes) {
      Object.assign(clip, changes);
      return { ...clip };
    }
  };
  const service = new ShortsRepurposingService(db, {}, {
    dataRoot: path.join(root, 'shorts'),
    probeMedia: async () => ({ video: true, width: 1920, height: 1080 }),
    runFFmpeg
  });
  return { service, clip };
}

test('Library Shorts use shared captions and rendering while preserving crop and stacked drafts', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shorts-engine-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'source.mp4');
  await fs.writeFile(sourcePath, 'source video');

  for (const layout of ['crop', 'stacked']) {
    const filters = [];
    const assCaptions = [];
    const runFFmpeg = async (args, { cwd } = {}) => {
      const filterIndex = args.indexOf('-filter_complex');
      if (filterIndex >= 0) {
        filters.push(args[filterIndex + 1]);
        const assFile = (await fs.readdir(cwd)).find(name => name.endsWith('.ass'));
        assCaptions.push(await fs.readFile(path.join(cwd, assFile), 'utf8'));
      }
      const outputPath = args[args.length - 1];
      if (outputPath.endsWith('.part.mp4')) await fs.writeFile(path.resolve(cwd, outputPath), 'rendered video');
    };
    const { service, clip } = createService(root, layout, runFFmpeg);

    const rendered = await service.render('production-1', clip.id);

    assert.equal(rendered.status, 'rendered');
    assert.equal(rendered.layout, layout, 'the saved layout value stays compatible with existing drafts');
    assert.ok((await fs.stat(rendered.outputPath)).size > 0);
    assert.match(await fs.readFile(rendered.captionsPath, 'utf8'), /00:00:00,000 --> 00:00:12,000/);
    assert.match(assCaptions[0], /A USEFUL EXCERPT FROM THE SOURCE/);
    assert.match(filters[0], /subtitles=.*\.ass/);
    if (layout === 'crop') assert.match(filters[0], /crop=1080:1920/);
    if (layout === 'stacked') assert.match(filters[0], /boxblur=28:3.*overlay=\(W-w\)\/2/);
  }
});

test('Library Shorts keep approval and scheduling locks', async () => {
  const clip = { id: 'short-locked', productionId: 'production-1', status: 'scheduled' };
  const db = {
    async getProductionBundle() {
      return { assets: { finalVideo: { path: 'source.mp4', simulated: false } } };
    },
    async getShortClip() { return clip; }
  };
  const service = new ShortsRepurposingService(db, {});

  await assert.rejects(service.update('production-1', clip.id, { title: 'Changed' }), error => error.status === 409);
  await assert.rejects(service.render('production-1', clip.id), error => error.status === 409);
  await assert.rejects(
    service.approve('production-1', clip.id, { confirmed: false }),
    error => error.status === 409 && error.code === 'SHORT_APPROVAL_REQUIRED'
  );
});
