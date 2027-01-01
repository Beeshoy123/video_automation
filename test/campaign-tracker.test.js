const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { CampaignIntakeService } = require('../utils/campaign-intake-service');
const { CampaignTrackerService } = require('../utils/campaign-tracker-service');
const { registerOperatorRoutes } = require('../routes/operator-routes');

test('campaign tracker persists checklist, posting deadline, metrics and minimum-pay estimates', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-tracker-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let now = new Date('2026-12-30T12:00:00.000Z');
  const tracker = new CampaignTrackerService(root, { now: () => now });
  const intake = new CampaignIntakeService(root, { mediaProvider: {} });
  await intake.listCampaigns();

  const app = express();
  app.use(express.json());
  registerOperatorRoutes({
    app,
    campaignIntake: intake,
    campaignTracker: tracker,
    requireAPIKey: () => (_req, _res, next) => next()
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/campaigns/new-campaign/tracker`;
  const call = async (url = '', method = 'GET', body) => {
    const response = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: response.status, data: await response.json() };
  };

  const initial = await call();
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.data.tracker.settings, { ratePerThousand: 1, feePercent: 10, minimumPay: 3, maximumPay: 500 });
  assert.deepEqual(initial.data.tracker.clips, []);

  const settings = await call('/settings', 'PUT', { ratePerThousand: 2.5, feePercent: 12, minimumPay: 4, maximumPay: 100 });
  assert.deepEqual(settings.data.tracker.settings, { ratePerThousand: 2.5, feePercent: 12, minimumPay: 4, maximumPay: 100 });
  assert.equal((await call('/settings', 'PUT', { ratePerThousand: 2, feePercent: 101, minimumPay: 4, maximumPay: 100 })).status, 400);
  assert.equal((await call('/settings', 'PUT', { ratePerThousand: 2, feePercent: 10, minimumPay: 4, maximumPay: 3 })).status, 400);

  const created = await call('/clips', 'POST', {
    title: 'Launch highlight',
    minutesSpent: 12.5,
    checklist: { approvedFootage: true, adBanner: true, adCaption: false }
  });
  assert.equal(created.status, 201);
  const clip = created.data.tracker.clips[0];
  assert.equal(clip.estimatedPay, 0);
  assert.equal(clip.checklist.approvedFootage, true);
  assert.equal(clip.checklist.adCaption, false);

  now = new Date('2026-12-30T12:05:00.000Z');
  const posted = await call(`/clips/${clip.id}/post`, 'POST');
  assert.equal(posted.data.tracker.clips[0].postedAt, now.toISOString());
  assert.equal(posted.data.tracker.clips[0].submitBy, '2026-12-30T12:35:00.000Z');
  assert.equal((await call(`/clips/${clip.id}/post`, 'POST')).status, 409);

  const belowMinimum = await call(`/clips/${clip.id}`, 'PUT', {
    title: 'Launch highlight',
    postUrl: '',
    minutesSpent: 14,
    views: 1000,
    approval: 'pending',
    checklist: { approvedFootage: true, adBanner: true, adCaption: true }
  });
  assert.equal(belowMinimum.data.tracker.clips[0].grossPay, 2.5);
  assert.equal(belowMinimum.data.tracker.clips[0].eligibleForMinimum, false);
  assert.equal(belowMinimum.data.tracker.clips[0].estimatedPay, 0);

  const updated = await call(`/clips/${clip.id}`, 'PUT', {
    title: 'Launch highlight',
    postUrl: 'https://example.com/posted-clip',
    minutesSpent: 14,
    views: 3000,
    approval: 'approved',
    checklist: { approvedFootage: true, adBanner: true, adCaption: true }
  });
  const saved = updated.data.tracker.clips[0];
  assert.equal(saved.views, 3000);
  assert.equal(saved.approval, 'approved');
  assert.equal(saved.grossPay, 7.5);
  assert.equal(saved.estimatedPay, 6.6);
  assert.equal(saved.checklist.adCaption, true);

  const capped = await call('/settings', 'PUT', { ratePerThousand: 2.5, feePercent: 12, minimumPay: 4, maximumPay: 5 });
  assert.equal(capped.data.tracker.clips[0].estimatedPay, 5);
  assert.equal(capped.data.tracker.clips[0].capped, true);

  const persisted = await tracker.get('new-campaign');
  assert.equal(persisted.clips[0].postUrl, 'https://example.com/posted-clip');
  assert.equal(persisted.clips[0].estimatedPay, 5);
  assert.equal((await call(`/clips/${clip.id}`, 'PUT', {
    title: 'Invalid link',
    postUrl: 'javascript:alert(1)',
    minutesSpent: 1,
    views: 100,
    approval: 'pending',
    checklist: { approvedFootage: false, adBanner: false, adCaption: false }
  })).status, 400);

  const platformPosts = await tracker.createPlatformPosts('new-campaign', 'clip-package-1');
  assert.deepEqual(platformPosts.clips.slice(0, 2).map(item => item.platform), ['instagram', 'tiktok']);
  assert.ok(platformPosts.clips.slice(0, 2).every(item =>
    item.checklist.approvedFootage && item.checklist.adBanner && item.checklist.adCaption
  ));
  assert.equal((await tracker.createPlatformPosts('new-campaign', 'clip-package-1')).clips.length, platformPosts.clips.length);
});

test('campaign tracker adds the default maximum pay when loading older tracker files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-tracker-legacy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const tracker = new CampaignTrackerService(root);
  const file = tracker.filePath('legacy-campaign');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({
    campaignId: 'legacy-campaign',
    settings: { ratePerThousand: 1, feePercent: 10, minimumPay: 3 },
    clips: []
  }));
  assert.deepEqual((await tracker.get('legacy-campaign')).settings, {
    ratePerThousand: 1, feePercent: 10, minimumPay: 3, maximumPay: 500
  });
});
