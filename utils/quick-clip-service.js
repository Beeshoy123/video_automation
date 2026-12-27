// ENGINE: FFmpeg & Cut · used by: Clip to Shorts
// Quick clip: any long video in, vertical MP4 Shorts out. No campaign rules, no logo.
// Each source lives in data/clips/<id>/ with its upload, a source.json and its rendered clips.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const { getFFmpegPath, probeMedia } = require('./ffmpeg');
const { buildAss, CAPTION_STYLES } = require('./clip-captions');
const geometry = require('../dashboard/clip-geometry');
const linkImport = require('./link-import');

const EXTENSIONS = ['.mp4', '.mov', '.m4v', '.webm'];
const SOURCE_ID = /^src_[0-9a-f]{32}$/;
const CLIP_FILE = /^clip-\d+-[0-9a-f]{6}\.mp4$/;
const MIN_SECONDS = 5;
const MAX_SECONDS = 60;
const BIN_SECONDS = 0.5;
const SAMPLE_RATE = 8000;

const invalid = (message, status = 400) => Object.assign(new Error(message), { status });
const clamp = (value, min, max, fallback) => {
  const number = value === undefined || value === null || value === '' ? NaN : Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

// Loudest non-overlapping windows. Loudness is the only signal: it does not understand speech.
function suggestWindows(levels, duration, clipSeconds = 30, maxClips = 5) {
  const length = Math.min(duration, clamp(clipSeconds, MIN_SECONDS, MAX_SECONDS, 30));
  const loudest = levels.reduce((max, level) => Math.max(max, level), 0);
  if (!loudest || !(duration > 0)) return [];
  const size = Math.min(levels.length, Math.max(1, Math.round(length / BIN_SECONDS)));
  const sums = [0];
  for (const level of levels) sums.push(sums[sums.length - 1] + level);
  const candidates = [];
  for (let index = 0; index + size <= levels.length; index += 1) {
    let peak = 0;
    for (let offset = index; offset < index + size; offset += 1) peak = Math.max(peak, levels[offset]);
    const start = Math.min(index * BIN_SECONDS, Math.max(0, duration - length));
    candidates.push({ start, score: ((sums[index + size] - sums[index]) / size) * 0.65 + peak * 0.35 });
  }
  candidates.sort((a, b) => b.score - a.score || a.start - b.start);
  const chosen = [];
  for (const candidate of candidates) {
    if (chosen.length >= maxClips || candidate.score <= 0) break;
    if (chosen.some(other => Math.abs(other.start - candidate.start) < length - 0.001)) continue;
    chosen.push(candidate);
  }
  const top = chosen.length ? chosen[0].score : 1;
  // Near-silent stretches are not worth suggesting.
  return chosen.filter(window => window.score >= top * 0.1).map(window => ({
    start: Number(window.start.toFixed(2)),
    duration: Number(length.toFixed(2)),
    loudness: Math.round((window.score / top) * 100)
  }));
}

function downsample(levels, points = 240) {
  if (levels.length <= points) return levels.map(level => Number(level.toFixed(4)));
  return Array.from({ length: points }, (_, index) => {
    const from = Math.floor(index * levels.length / points);
    const to = Math.max(from + 1, Math.floor((index + 1) * levels.length / points));
    return Number(Math.max(...levels.slice(from, to)).toFixed(4));
  });
}

class QuickClipService {
  constructor(rootDir, options = {}) {
    this.root = path.resolve(rootDir, 'data', 'clips');
    this.fontsDir = path.resolve(__dirname, '..', 'dashboard', 'fonts');
    this.maxUploadBytes = Number(options.maxUploadBytes || Number(process.env.MAX_CLIP_UPLOAD_GB || 4) * 1024 ** 3);
    this.downloader = options.downloader; // defaults to yt-dlp
  }

  ffmpegPath() {
    const preferred = getFFmpegPath();
    return preferred === 'ffmpeg' || fs.existsSync(preferred) ? preferred : 'ffmpeg';
  }

  folder(sourceId) {
    if (!SOURCE_ID.test(String(sourceId))) throw invalid('Unknown video', 404);
    return path.join(this.root, sourceId);
  }

  // ----- sources -----
  async saveUpload(stream, filename) {
    const name = path.basename(String(filename || '').replaceAll('\\', '/')).slice(0, 180);
    const extension = path.extname(name).toLowerCase();
    if (!EXTENSIONS.includes(extension)) throw invalid('Use an MP4, MOV, M4V or WebM video');
    const { id, folder } = await this.newFolder();
    const filePath = path.join(folder, `source${extension}`);
    try {
      let bytes = 0;
      const limit = this.maxUploadBytes;
      const counter = new Transform({
        transform(chunk, _encoding, done) {
          bytes += chunk.length;
          done(bytes > limit ? invalid('The video is larger than the upload limit (MAX_CLIP_UPLOAD_GB)', 413) : null, chunk);
        }
      });
      // Written straight to disk, so a large video is never held in memory.
      await pipeline(stream, counter, fs.createWriteStream(filePath));
      if (!bytes) throw invalid('The uploaded file is empty');
      return await this.register(id, name, `source${extension}`, bytes);
    } catch (error) {
      await fs.promises.rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async importLink(link, { onProgress } = {}) {
    const url = linkImport.youtubeUrl(link);
    const { id, folder } = await this.newFolder();
    try {
      const { title } = await linkImport.download(url, folder, { command: this.downloader, maxBytes: this.maxUploadBytes, ffmpegPath: this.ffmpegPath(), onProgress });
      const file = (await fs.promises.readdir(folder)).find(entry => EXTENSIONS.some(extension => entry === `source${extension}`));
      if (!file) throw invalid('Nothing was downloaded. Live streams and videos over the size limit are skipped.');
      const { size } = await fs.promises.stat(path.join(folder, file));
      if (size > this.maxUploadBytes) throw invalid('The video is larger than the upload limit (MAX_CLIP_UPLOAD_GB)', 413);
      return await this.register(id, (title || 'YouTube video').slice(0, 180), file, size);
    } catch (error) {
      await fs.promises.rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async newFolder() {
    const id = `src_${crypto.randomUUID().replaceAll('-', '')}`;
    const folder = this.folder(id);
    await fs.promises.mkdir(folder, { recursive: true });
    return { id, folder };
  }

  // Shared by upload and link import: check the file is usable, then list it.
  async register(id, name, file, sizeBytes) {
    const folder = this.folder(id);
    const media = await this.probe(path.join(folder, file));
    if (!media.video) throw invalid('That file has no video picture');
    if (!(media.duration >= MIN_SECONDS)) throw invalid(`The video must be at least ${MIN_SECONDS} seconds long`);
    const source = { id, name, file, sizeBytes, duration: media.duration, width: media.width, height: media.height, hasAudio: media.audio, createdAt: new Date().toISOString() };
    await fs.promises.writeFile(path.join(folder, 'source.json'), JSON.stringify(source, null, 2));
    return source;
  }

  probe(filePath) {
    return probeMedia(filePath, this.ffmpegPath());
  }

  async getSource(sourceId) {
    try {
      return JSON.parse(await fs.promises.readFile(path.join(this.folder(sourceId), 'source.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw invalid('Unknown video', 404);
      throw error;
    }
  }

  async listSources() {
    const names = await fs.promises.readdir(this.root).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const sources = await Promise.all(names.filter(name => SOURCE_ID.test(name)).map(async name => {
      const source = await this.getSource(name).catch(() => null);
      return source && { ...source, clips: await this.listClips(name) };
    }));
    return sources.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listClips(sourceId) {
    const names = await fs.promises.readdir(this.folder(sourceId)).catch(() => []);
    return names.filter(name => CLIP_FILE.test(name)).sort().reverse();
  }

  async sourcePath(sourceId) {
    const source = await this.getSource(sourceId);
    return path.join(this.folder(sourceId), source.file);
  }

  clipPath(sourceId, file) {
    if (!CLIP_FILE.test(String(file))) throw invalid('Unknown clip', 404);
    return path.join(this.folder(sourceId), file);
  }

  async deleteSource(sourceId) {
    await this.getSource(sourceId);
    await fs.promises.rm(this.folder(sourceId), { recursive: true, force: true });
  }

  // ----- loudness analysis -----
  async audioLevels(filePath) {
    const samplesPerBin = SAMPLE_RATE * BIN_SECONDS;
    const levels = [];
    let sum = 0;
    let count = 0;
    let carry = null;
    await this.run(['-v', 'error', '-i', filePath, '-map', '0:a:0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', '-'], {
      onData: chunk => {
        const data = carry ? Buffer.concat([carry, chunk]) : chunk;
        const whole = data.length - (data.length % 2);
        for (let offset = 0; offset < whole; offset += 2) {
          const sample = data.readInt16LE(offset) / 32768;
          sum += sample * sample;
          count += 1;
          if (count === samplesPerBin) {
            levels.push(Math.sqrt(sum / count));
            sum = 0;
            count = 0;
          }
        }
        carry = whole < data.length ? data.subarray(whole) : null;
      }
    });
    if (count) levels.push(Math.sqrt(sum / count));
    return levels;
  }

  async analyze(sourceId, { clipSeconds = 30, maxClips = 5 } = {}) {
    const source = await this.getSource(sourceId);
    if (!source.hasAudio) return { waveform: [], suggestions: [], note: 'This video has no sound, so pick the clip times yourself.' };
    const levels = await this.audioLevels(path.join(this.folder(sourceId), source.file));
    const suggestions = suggestWindows(levels, source.duration, clipSeconds, clamp(maxClips, 1, 10, 5));
    return { waveform: downsample(levels), suggestions, note: suggestions.length ? null : 'The sound is silent, so pick the clip times yourself.' };
  }

  // ----- rendering -----
  cleanSettings(source, input = {}) {
    const start = Number(input.start);
    const duration = Number(input.duration);
    if (!Number.isFinite(start) || !Number.isFinite(duration)) throw invalid('Choose the clip start and length');
    if (duration < MIN_SECONDS - 0.001 || duration > MAX_SECONDS + 0.001) throw invalid(`A clip must be ${MIN_SECONDS} to ${MAX_SECONDS} seconds long`);
    if (start < 0 || start + duration > source.duration + 0.1) throw invalid('The clip goes past the end of the video');
    const captions = (Array.isArray(input.captions) ? input.captions : []).slice(0, 300)
      .map(caption => ({ start: Number(caption?.start), end: Number(caption?.end), text: String(caption?.text || '').slice(0, 200) }))
      .filter(caption => Number.isFinite(caption.start) && Number.isFinite(caption.end) && caption.end > caption.start && caption.text.trim());
    return {
      start,
      duration,
      layout: geometry.LAYOUTS.includes(input.layout) ? input.layout : 'fill',
      panX: clamp(input.panX, 0, 100, 50),
      zoom: clamp(input.zoom, 1, 2, 1),
      banner: String(input.banner || '').slice(0, 80),
      watermark: String(input.watermark || '').slice(0, 40),
      progressBar: Boolean(input.progressBar),
      captions,
      captionStyle: CAPTION_STYLES.includes(input.captionStyle) ? input.captionStyle : 'pop',
      captionSize: clamp(input.captionSize, 40, 110, 68),
      captionY: clamp(input.captionY, 20, 88, 74)
    };
  }

  buildFilter(source, settings, { assFile, fontsDir }) {
    const f = geometry.frame(source.width, source.height, settings);
    const picture = `scale=${f.width}:${f.height},crop=${f.cropWidth}:${f.cropHeight}:${f.cropX}:${f.cropY}`;
    let chain;
    if (settings.layout === 'blur') {
      // Blurred at quarter size (much faster), darkened, then scaled back up.
      chain = '[0:v]split[back][front];'
        + '[back]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,gblur=sigma=11,colorchannelmixer=rr=0.55:gg=0.55:bb=0.55,scale=1080:1920[bg];'
        + `[front]${picture}[fg];[bg][fg]overlay=${f.padX}:${f.padY}`;
    } else {
      chain = `[0:v]${picture}`;
      if (f.cropWidth < geometry.OUTPUT_WIDTH || f.cropHeight < geometry.OUTPUT_HEIGHT) chain += `,pad=1080:1920:${f.padX}:${f.padY}:black`;
    }
    chain += ',setsar=1,fps=30';
    if (settings.progressBar) {
      chain += `,drawbox=x=0:y=1904:w=1080:h=16:color=white@0.22:t=fill[base];color=c=0xff3b5c:s=1080x16:r=30:d=${settings.duration}[bar];`
        + `[base][bar]overlay=x='-1080+1080*t/${settings.duration}':y=1904:shortest=1`;
    }
    return `${chain},subtitles=${assFile}:fontsdir=${fontsDir},format=yuv420p[out]`;
  }

  async render(sourceId, input, { onProgress } = {}) {
    const source = await this.getSource(sourceId);
    const settings = this.cleanSettings(source, input);
    const folder = this.folder(sourceId);
    const file = `clip-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.mp4`;
    const assFile = file.replace('.mp4', '.ass');
    // Written under another name until it is complete, so a half-made clip is never listed.
    const partFile = file.replace('.mp4', '.part.mp4');
    await this.removeLeftovers(folder);
    await fs.promises.writeFile(path.join(folder, assFile), buildAss({ ...settings, startSeconds: settings.start }));
    // FFmpeg runs inside the source folder with relative names, so drive letters and spaces
    // never need escaping inside the filter.
    const fontsDir = path.relative(folder, this.fontsDir).replaceAll('\\', '/');
    const args = [
      '-y', '-v', 'error', '-nostats', '-progress', 'pipe:1',
      '-ss', String(settings.start), '-t', String(settings.duration), '-i', source.file,
      '-filter_complex', this.buildFilter(source, settings, { assFile, fontsDir }),
      '-map', '[out]', '-map', '0:a:0?', '-map_metadata', '-1', '-t', String(settings.duration),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', partFile
    ];
    try {
      await this.run(args, {
        cwd: folder,
        onData: chunk => {
          const times = [...String(chunk).matchAll(/out_time_us=(\d+)/g)];
          if (times.length && onProgress) onProgress(Math.min(99, Math.round(Number(times.at(-1)[1]) / 1e4 / settings.duration)));
        }
      });
      await fs.promises.rename(path.join(folder, partFile), path.join(folder, file));
    } catch (error) {
      await fs.promises.rm(path.join(folder, partFile), { force: true });
      throw error;
    } finally {
      await fs.promises.rm(path.join(folder, assFile), { force: true });
    }
    return { sourceId, file, start: settings.start, duration: settings.duration };
  }

  // Files from a render that was cut off (app closed mid-way). Renders run one at a time.
  async removeLeftovers(folder) {
    const names = await fs.promises.readdir(folder);
    await Promise.all(names.filter(name => /\.(part\.mp4|ass)$/.test(name))
      .map(name => fs.promises.rm(path.join(folder, name), { force: true })));
  }

  run(args, { cwd, onData } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.ffmpegPath(), args, { cwd, windowsHide: true });
      let errors = '';
      child.stdout.on('data', chunk => onData?.(chunk));
      child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
      child.on('error', reject);
      child.on('close', code => (code === 0 ? resolve() : reject(new Error(`FFmpeg failed: ${errors.trim().split('\n').slice(-3).join(' ') || `exit code ${code}`}`))));
    });
  }
}

module.exports = { QuickClipService, suggestWindows, MIN_SECONDS, MAX_SECONDS, BIN_SECONDS };
