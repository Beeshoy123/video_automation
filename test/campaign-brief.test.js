const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CampaignIntakeService } = require('../utils/campaign-intake-service');

test('campaign export brief validates footage/audio IDs, required metadata, AI flags, ratio, and duration', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-brief-policy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = new CampaignIntakeService(root, { mediaProvider: {} });
  const campaign = await service.createCampaign({
    name: 'Policy test',
    allowedFootageIds: ['footage-approved'],
    allowedAudioIds: ['original'],
    requiredHashtags: ['#Brand'],
    requiredTags: ['campaign-tag'],
    bannedAiVisualFlags: ['aiVisuals'],
    aspectRatio: '9:16',
    maxDuration: 15
  });

  assert.deepEqual(service.validateExportBrief(campaign, {
    assetId: 'footage-approved',
    audioId: 'original',
    postCaption: '#Ad\n#Brand',
    tags: ['campaign-tag'],
    aspectRatio: '9:16',
    duration: 15
  }), { valid: true, errors: [] });

  const invalid = service.validateExportBrief(campaign, {
    assetId: 'footage-blocked',
    audioId: 'unapproved-audio',
    postCaption: '#Ad',
    tags: [],
    aiVisuals: true,
    aspectRatio: '16:9',
    duration: 20
  });
  assert.deepEqual(new Set(invalid.errors.map(error => error.code)), new Set([
    'FOOTAGE_ID_NOT_ALLOWED', 'AUDIO_ID_NOT_ALLOWED', 'AUDIO_ID_UNSUPPORTED', 'REQUIRED_HASHTAG_MISSING',
    'REQUIRED_TAG_MISSING', 'AI_VISUAL_FLAG_BANNED', 'ASPECT_RATIO_MISMATCH',
    'MAX_DURATION_EXCEEDED'
  ]));
  assert.throws(() => service.throwBriefValidation(invalid), error =>
    error.status === 422 && error.code === 'CAMPAIGN_BRIEF_INVALID' &&
    error.validation.errors === invalid.errors
  );
  assert.ok(service.generateCaption(campaign).text.includes('#Brand'));
});

test('campaign rendering blocks a disallowed footage ID before exporting', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-brief-gate-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let renderCount = 0;
  const mediaProvider = {
    probe: async () => ({ duration: 20, audio: true, video: true, width: 640, height: 360 }),
    run: async () => { renderCount += 1; },
    describe: () => ({ id: 'test-provider' })
  };
  const service = new CampaignIntakeService(root, { mediaProvider });
  const campaign = await service.createCampaign({
    name: 'Footage gate',
    allowedFootageIds: ['another-asset']
  });
  const asset = await service.ingest(campaign.id, {
    filename: 'source.mp4',
    sourceFolder: campaign.approvedFolder,
    buffer: Buffer.from('video'),
    rightsConfirmed: true
  });
  await service.saveLogo(campaign.id, { filename: 'logo.png', buffer: Buffer.from('logo') });

  await assert.rejects(service.renderClip(campaign.id, {
    assetId: asset.id,
    startSeconds: 0,
    duration: 10
  }), error => error.status === 422 && error.code === 'CAMPAIGN_BRIEF_INVALID' &&
    error.validation.errors.some(issue => issue.code === 'FOOTAGE_ID_NOT_ALLOWED'));
  assert.equal(renderCount, 0);
});
