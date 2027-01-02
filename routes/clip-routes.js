// ===== ROOM 2 · CLIP TO SHORTS · quick clip API =====
// Engine: FFmpeg & Cut (utils/quick-clip-service.js).
const crypto = require('crypto');
const path = require('path');
const { TaskManager } = require('../utils/task-manager');
const { youtubeUrl } = require('../utils/link-import');

function registerClipRoutes({ app, quickClips, campaignIntake, requireAPIKey }) {
  const protect = requireAPIKey();
  const jobs = new Map();
  // One render at a time keeps the computer usable.
  const renders = new TaskManager({ maxConcurrent: 1, maxQueued: 20 });
  const speechFinds = new TaskManager({ maxConcurrent: 1, maxQueued: 10 });
  // Downloads queue separately so a slow link never blocks a render.
  const imports = new TaskManager({ maxConcurrent: 1, maxQueued: 3 });
  const track = job => {
    jobs.set(job.id, job);
    while (jobs.size > 100) jobs.delete(jobs.keys().next().value);
  };
  const fail = (res, error) => res.status(error.status || 500).json({
    success: false,
    error: error.message,
    ...(error.code && { code: error.code }),
    ...(error.validation && { validation: error.validation })
  });
  const handle = action => async (req, res) => {
    try { await action(req, res); } catch (error) { if (!res.headersSent) fail(res, error); }
  };
  const sendMedia = (res, filePath, options = {}) => res.sendFile(path.basename(filePath), { root: path.dirname(filePath), ...options }, error => {
    if (error && !res.headersSent) res.status(404).json({ error: 'File not found' });
  });

  app.get('/api/clips/sources', handle(async (_req, res) => res.json({ sources: await quickClips.listSources() })));

  app.post('/api/campaigns/:campaignId/source-assets/:assetId/editor-source', protect, handle(async (req, res) => {
    const { asset, sourcePath } = await campaignIntake.editorSource(req.params.campaignId, req.params.assetId);
    const source = await quickClips.registerReference(sourcePath, asset.filename, {
      campaignId: req.params.campaignId,
      assetId: asset.id
    });
    res.status(201).json({ success: true, source, campaignId: req.params.campaignId, assetId: asset.id });
  }));

  app.put('/api/clips/sources', protect, handle(async (req, res) => {
    let filename;
    try { filename = decodeURIComponent(req.get('x-file-name') || ''); } catch (_error) { filename = ''; }
    try {
      res.status(201).json({ success: true, source: await quickClips.saveUpload(req, filename) });
    } catch (error) {
      req.resume();
      throw error;
    }
  }));

  app.post('/api/clips/sources/link', protect, handle(async (req, res) => {
    const url = youtubeUrl(req.body?.url); // reject bad links before queueing
    if (!imports.canAccept()) return fail(res, Object.assign(new Error('Too many downloads are waiting. Try again shortly.'), { status: 429 }));
    const job = { id: `clipjob_${crypto.randomUUID()}`, status: 'queued', progress: 0 };
    const task = imports.submit(job.id, async () => {
      job.status = 'downloading';
      return quickClips.importLink(url, { onProgress: progress => { job.progress = progress; } });
    });
    track(job);
    task.then(
      source => Object.assign(job, { status: 'done', progress: 100, sourceId: source.id }),
      error => Object.assign(job, { status: 'failed', error: error.message })
    );
    return res.status(202).json({ success: true, job });
  }));

  app.get('/api/clips/sources/:sourceId/video', handle(async (req, res) => sendMedia(res, await quickClips.sourcePath(req.params.sourceId))));

  app.delete('/api/clips/sources/:sourceId', protect, handle(async (req, res) => {
    await quickClips.deleteSource(req.params.sourceId);
    res.json({ success: true });
  }));

  app.post('/api/clips/sources/:sourceId/analyze', protect, handle(async (req, res) => {
    const result = req.body?.mode === 'scoreboard'
      ? await quickClips.analyzeScoreboard(req.params.sourceId, req.body || {})
      : await quickClips.analyze(req.params.sourceId, req.body || {});
    res.json({ success: true, ...result });
  }));

  app.post('/api/clips/sources/:sourceId/camera-cuts', protect, handle(async (req, res) => {
    res.json({ success: true, ...await quickClips.analyzeCameraCuts(req.params.sourceId, req.body || {}) });
  }));

  app.post('/api/clips/sources/:sourceId/speech-moments', protect, handle(async (req, res) => {
    const { sourceId } = req.params;
    const clipSeconds = Number(req.body?.clipSeconds ?? 30);
    if (!Number.isFinite(clipSeconds) || clipSeconds < 5 || clipSeconds > 60) {
      return fail(res, Object.assign(new Error('Choose a clip length from 5 to 60 seconds.'), { status: 400 }));
    }
    await quickClips.assertSpeechMomentsReady(sourceId);
    if (!speechFinds.canAccept()) {
      return fail(res, Object.assign(new Error('Too many speech searches are waiting. Try again shortly.'), { status: 429 }));
    }
    const job = { id: `clipjob_${crypto.randomUUID()}`, sourceId, status: 'queued', stage: 'queued', progress: 0 };
    const task = speechFinds.submit(job.id, () => {
      job.status = 'transcribing';
      job.stage = 'transcribing';
      return quickClips.findSpeechMoments(sourceId, {
        clipSeconds,
        onProgress: progress => Object.assign(job, progress, { status: progress.stage })
      });
    });
    track(job);
    task.then(
      result => Object.assign(job, { status: 'done', stage: 'complete', progress: 100, result }),
      error => Object.assign(job, { status: 'failed', error: error.message })
    );
    return res.status(202).json({ success: true, job });
  }));

  app.post('/api/clips/sources/:sourceId/transcribe', protect, handle(async (req, res) => {
    const captions = await quickClips.transcribe(req.params.sourceId, req.body || {});
    res.json({ success: true, captions });
  }));

  app.post('/api/clips/sources/:sourceId/cuts', protect, handle(async (req, res) => {
    res.json({ success: true, ...await quickClips.findCuts(req.params.sourceId, req.body || {}) });
  }));

  app.post('/api/clips/sources/:sourceId/render', protect, handle(async (req, res) => {
    const { sourceId } = req.params;
    const source = await quickClips.getSource(sourceId);
    if (source.campaignId || source.campaignAssetId) {
      return fail(res, Object.assign(new Error('Campaign footage must render through campaign compliance checks'), { status: 403 }));
    }
    quickClips.cleanSettings(source, req.body || {}); // reject bad settings before queueing
    const job = { id: `clipjob_${crypto.randomUUID()}`, sourceId, status: 'queued', progress: 0 };
    const task = renders.submit(job.id, async () => {
      job.status = 'rendering';
      return quickClips.render(sourceId, req.body || {}, { onProgress: progress => { job.progress = progress; } });
    });
    track(job);
    task.then(
      result => Object.assign(job, { status: 'done', progress: 100, result }),
      error => Object.assign(job, {
        status: 'failed', error: error.message,
        ...(error.code && { code: error.code }),
        ...(error.validation && { validation: error.validation })
      })
    );
    res.status(202).json({ success: true, job });
  }));

  app.get('/api/clips/jobs/:jobId', (req, res) => {
    const job = jobs.get(req.params.jobId);
    return job ? res.json({ job }) : res.status(404).json({ error: 'Job not found' });
  });

  app.get('/api/clips/sources/:sourceId/clips/:file', handle(async (req, res) => {
    const filePath = quickClips.clipPath(req.params.sourceId, req.params.file);
    sendMedia(res, filePath, req.query.download ? { headers: { 'Content-Disposition': `attachment; filename="${req.params.file}"` } } : {});
  }));
}

module.exports = { registerClipRoutes };
