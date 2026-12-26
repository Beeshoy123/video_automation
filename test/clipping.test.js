const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CampaignIntakeService } = require('../utils/campaign-intake-service');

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
  assert.equal(proposals[0].startSeconds, 0);
  assert.ok(proposals.at(-1).startSeconds > 3000);
  assertValidWindows(proposals, 3600);
});

test('highlight suggestions handle short videos and cuts near the end', () => {
  assert.deepEqual(service.buildProposals(8, [], null), []);
  assert.equal(service.buildProposals(3600, [], null).length, 1);
  assertValidWindows(service.buildProposals(95, [40, 80, 92, 94], null), 95);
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
    const asset = await local.ingest('demo', { filename: 'a.mp4', sourceFolder: 'data\\campaigns\\demo\\approved-footage', buffer: Buffer.from('x') });
    assert.ok(!asset.path.includes('\\'));
    await fs.access(local.resolveAssetPath(asset));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
