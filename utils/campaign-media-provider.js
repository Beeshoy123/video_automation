// ENGINE: FFmpeg & Cut · used by: Create from Scratch, Clip to Shorts, Library & Publish
const { getFFmpegPath, probeMedia, runFFmpeg } = require('./ffmpeg');

class CampaignMediaProvider {
  constructor(id = 'campaign-media-provider') {
    this.id = id;
  }

  describe() {
    return { id: this.id, name: this.id, approvedFootageOnly: true, preservesOriginalAudio: true };
  }

  async probe() { throw new Error('Campaign media provider must implement probe'); }
  async detectSceneChanges() { throw new Error('Campaign media provider must implement detectSceneChanges'); }
  async detectAudioPeak() { throw new Error('Campaign media provider must implement detectAudioPeak'); }
  async render() { throw new Error('Campaign media provider must implement render'); }
}

class LocalFfmpegCampaignProvider extends CampaignMediaProvider {
  constructor(options = {}) {
    super('local-ffmpeg');
    this.ffmpegPath = options.ffmpegPath || getFFmpegPath();
    this.probeMedia = options.probeMedia || probeMedia;
    this.runFFmpeg = options.runFFmpeg || runFFmpeg;
  }

  describe() {
    return { ...super.describe(), name: 'Local FFmpeg campaign renderer', supportsTimedSubtitles: true, supportsLogoOverlay: true, supportsLayouts: ['fill', 'blur', 'fit'], addedMusic: false };
  }

  probe(filePath) {
    return this.probeMedia(filePath, this.ffmpegPath);
  }

  async detectSceneChanges(filePath) {
    const { stderr } = await this.runFFmpeg([
      '-hide_banner', '-nostats', '-i', filePath,
      '-an', '-filter:v', "select='gt(scene,0.35)',showinfo", '-f', 'null', '-'
    ], { ffmpegPath: this.ffmpegPath, maxBuffer: 4 * 1024 * 1024 });
    return [...stderr.matchAll(/pts_time:([0-9.]+)/g)]
      .map(match => Number(match[1]))
      .filter(Number.isFinite);
  }

  async detectAudioPeak(filePath) {
    const { stderr } = await this.runFFmpeg([
      '-hide_banner', '-i', filePath, '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-'
    ], { ffmpegPath: this.ffmpegPath, maxBuffer: 2 * 1024 * 1024 });
    const match = stderr.match(/max_volume:\s*(-?[0-9.]+) dB/);
    const maxVolume = match ? Number(match[1]) : null;
    return Number.isFinite(maxVolume) ? { maxVolume, high: maxVolume >= -12 } : null;
  }

  async render(args, options = {}) {
    const result = await this.runFFmpeg(args, { ...options, ffmpegPath: this.ffmpegPath, maxBuffer: options.maxBuffer || 8 * 1024 * 1024 });
    return { ...result, provider: this.id, addedMusic: false, originalAudioOnly: true };
  }

  run(args, options = {}) {
    return this.runFFmpeg(args, { ...options, ffmpegPath: this.ffmpegPath });
  }
}

module.exports = { CampaignMediaProvider, LocalFfmpegCampaignProvider };
