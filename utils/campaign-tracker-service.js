const crypto = require('crypto');
const path = require('path');
const fs = require('fs').promises;

const DEFAULT_SETTINGS = Object.freeze({ ratePerThousand: 1, feePercent: 10, minimumPay: 3, maximumPay: 500 });
const CHECKLIST_FIELDS = Object.freeze(['approvedFootage', 'adBanner', 'adCaption']);
const SUBMISSION_WINDOW_MS = 30 * 60 * 1000;

class CampaignTrackerService {
  constructor(rootDir, { now = () => new Date() } = {}) {
    this.rootDir = rootDir;
    this.now = now;
    this.pendingWrites = new Map();
  }

  async get(campaignId) {
    return this.present(await this.read(campaignId));
  }

  async updateSettings(campaignId, input) {
    const settings = validateSettings(input);
    return this.mutate(campaignId, tracker => {
      tracker.settings = settings;
    });
  }

  async createClip(campaignId, input) {
    const values = validateClipInput(input, { creating: true });
    return this.mutate(campaignId, tracker => {
      tracker.clips.unshift({
        id: `clip_${crypto.randomUUID()}`,
        ...values,
        postUrl: '',
        postedAt: null,
        views: 0,
        approval: 'pending',
        createdAt: this.timestamp(),
        updatedAt: this.timestamp()
      });
    });
  }

  async createPlatformPosts(campaignId, packageId) {
    const packageKey = String(packageId || '');
    if (!/^[a-zA-Z0-9._-]{1,120}$/.test(packageKey)) throw httpError(400, 'Invalid export package ID');
    return this.mutate(campaignId, tracker => {
      for (const [platform, label] of [['tiktok', 'TikTok'], ['instagram', 'Instagram']]) {
        if (tracker.clips.some(clip => clip.exportPackageId === packageKey && clip.platform === platform)) continue;
        const values = validateClipInput({
          title: `Campaign clip ${packageKey} · ${label}`.slice(0, 120),
          minutesSpent: 0,
          checklist: { approvedFootage: true, adBanner: true, adCaption: true }
        }, { creating: true });
        tracker.clips.unshift({
          id: `clip_${crypto.randomUUID()}`,
          ...values,
          platform,
          exportPackageId: packageKey,
          postUrl: '',
          postedAt: null,
          views: 0,
          approval: 'pending',
          createdAt: this.timestamp(),
          updatedAt: this.timestamp()
        });
      }
    });
  }

  async updateClip(campaignId, clipId, input) {
    const values = validateClipInput(input);
    return this.mutate(campaignId, tracker => {
      const clip = tracker.clips.find(item => item.id === clipId);
      if (!clip) throw httpError(404, 'Tracked clip not found');
      Object.assign(clip, values, { updatedAt: this.timestamp() });
    });
  }

  async markPosted(campaignId, clipId) {
    return this.mutate(campaignId, tracker => {
      const clip = tracker.clips.find(item => item.id === clipId);
      if (!clip) throw httpError(404, 'Tracked clip not found');
      if (clip.postedAt) throw httpError(409, 'The submission countdown has already started for this clip');
      clip.postedAt = this.timestamp();
      clip.updatedAt = clip.postedAt;
    });
  }

  async mutate(campaignId, change) {
    const id = this.validateCampaignId(campaignId);
    const previous = this.pendingWrites.get(id) || Promise.resolve();
    const pending = previous.catch(() => {}).then(async () => {
      const tracker = await this.read(id);
      await change(tracker);
      await this.write(id, tracker);
      return this.present(tracker);
    });
    this.pendingWrites.set(id, pending);
    try {
      return await pending;
    } finally {
      if (this.pendingWrites.get(id) === pending) this.pendingWrites.delete(id);
    }
  }

  async read(campaignId) {
    const id = this.validateCampaignId(campaignId);
    try {
      const tracker = JSON.parse(await fs.readFile(this.filePath(id), 'utf8'));
      if (tracker.campaignId !== id || !Array.isArray(tracker.clips) || !tracker.settings) {
        throw new Error(`Campaign tracker data for "${id}" is invalid.`);
      }
      tracker.settings = validateSettings({ ...DEFAULT_SETTINGS, ...tracker.settings });
      return tracker;
    } catch (error) {
      if (error.code === 'ENOENT') return { campaignId: id, settings: { ...DEFAULT_SETTINGS }, clips: [] };
      throw error;
    }
  }

  async write(campaignId, tracker) {
    const file = this.filePath(campaignId);
    const directory = path.dirname(file);
    await fs.mkdir(directory, { recursive: true });
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(tracker, null, 2), { flag: 'wx' });
      await fs.rename(temporary, file);
    } catch (error) {
      await fs.rm(temporary, { force: true });
      throw error;
    }
  }

  present(tracker) {
    const { ratePerThousand, feePercent, minimumPay, maximumPay } = tracker.settings;
    return {
      campaignId: tracker.campaignId,
      settings: { ...tracker.settings },
      clips: tracker.clips.map(clip => {
        const grossPay = Math.round(clip.views * ratePerThousand / 1000 * 100) / 100;
        const eligibleForMinimum = grossPay >= minimumPay;
        const afterFee = Math.round(grossPay * (1 - feePercent / 100) * 100) / 100;
        const capped = eligibleForMinimum && afterFee > maximumPay;
        const estimatedPay = eligibleForMinimum ? Math.min(maximumPay, afterFee) : 0;
        const submitBy = clip.postedAt
          ? new Date(new Date(clip.postedAt).getTime() + SUBMISSION_WINDOW_MS).toISOString()
          : null;
        return { ...clip, submitBy, grossPay, eligibleForMinimum, capped, estimatedPay };
      })
    };
  }

  filePath(campaignId) {
    return path.resolve(this.rootDir, 'data', 'campaigns', this.validateCampaignId(campaignId), 'clip-tracker.json');
  }

  validateCampaignId(campaignId) {
    const id = String(campaignId || '');
    if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(id)) throw httpError(400, 'Invalid campaign ID');
    return id;
  }

  timestamp() {
    const value = new Date(this.now());
    if (Number.isNaN(value.getTime())) throw new Error('Campaign tracker clock returned an invalid date.');
    return value.toISOString();
  }
}

function validateSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'Campaign pay settings are required');
  const ratePerThousand = nonNegativeNumber(input.ratePerThousand, 'Rate per 1,000 views', 1_000_000);
  const feePercent = nonNegativeNumber(input.feePercent, 'Fee percentage', 100);
  const minimumPay = nonNegativeNumber(input.minimumPay, 'Minimum pay', 1_000_000);
  const maximumPay = nonNegativeNumber(input.maximumPay, 'Maximum pay per clip', 1_000_000);
  if (maximumPay < minimumPay) throw httpError(400, 'Maximum pay per clip must be at least the minimum pay');
  return { ratePerThousand, feePercent, minimumPay, maximumPay };
}

function validateClipInput(input, { creating = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'Clip details are required');
  const title = String(input.title || '').trim();
  if (!title || title.length > 120) throw httpError(400, 'Clip title is required and must be 120 characters or fewer');
  const minutesSpent = nonNegativeNumber(input.minutesSpent, 'Minutes spent', 100_000);
  const checklist = validateChecklist(input.checklist);
  const values = { title, minutesSpent, checklist };
  if (creating) return values;

  const postUrl = String(input.postUrl || '').trim();
  if (postUrl.length > 2048) throw httpError(400, 'Post link must be 2,048 characters or fewer');
  if (postUrl) {
    let url;
    try { url = new URL(postUrl); } catch (_error) { throw httpError(400, 'Post link must be a valid HTTP or HTTPS URL'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw httpError(400, 'Post link must be a valid HTTP or HTTPS URL');
  }
  const views = nonNegativeInteger(input.views, 'Views', 1_000_000_000_000);
  const approval = String(input.approval || '');
  if (!['pending', 'approved', 'rejected'].includes(approval)) throw httpError(400, 'Approval must be pending, approved or rejected');
  return { ...values, postUrl, views, approval };
}

function validateChecklist(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'Campaign checklist is required');
  const checklist = {};
  for (const field of CHECKLIST_FIELDS) {
    if (typeof input[field] !== 'boolean') throw httpError(400, 'Campaign checklist items must be checked or unchecked');
    checklist[field] = input[field];
  }
  return checklist;
}

function nonNegativeNumber(value, name, maximum) {
  if (value === '' || value === null || value === undefined) throw httpError(400, `${name} must be a number from 0 to ${maximum}`);
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > maximum) throw httpError(400, `${name} must be a number from 0 to ${maximum}`);
  return number;
}

function nonNegativeInteger(value, name, maximum) {
  const number = nonNegativeNumber(value, name, maximum);
  if (!Number.isInteger(number)) throw httpError(400, `${name} must be a whole number`);
  return number;
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

module.exports = { CampaignTrackerService, DEFAULT_SETTINGS };
