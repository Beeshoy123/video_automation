// ENGINE: FFmpeg & Cut · used by: Create from Scratch, Clip to Shorts, Library & Publish
const { execFile, spawn } = require('child_process');
const fsSync = require('fs');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

let cachedPath = null;

/**
 * Resolve the FFmpeg binary to use, in order of preference:
 * 1. FFMPEG_PATH environment variable
 * 2. Bundled binary from the optional ffmpeg-static package
 * 3. `ffmpeg` on the system PATH
 */
function getFFmpegPath() {
  if (cachedPath) {
    return cachedPath;
  }

  if (process.env.FFMPEG_PATH) {
    cachedPath = process.env.FFMPEG_PATH;
    return cachedPath;
  }

  try {
    cachedPath = require('ffmpeg-static');
  } catch (error) {
    cachedPath = null;
  }

  cachedPath = cachedPath || 'ffmpeg';
  return cachedPath;
}

function getFFprobePath() {
  if (process.env.FFPROBE_PATH) return process.env.FFPROBE_PATH;
  const ffmpegPath = getFFmpegPath();
  if (ffmpegPath !== 'ffmpeg') {
    const candidate = ffmpegPath.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1');
    if (candidate !== ffmpegPath && fsSync.existsSync(candidate)) return candidate;
  }
  return 'ffprobe';
}

async function checkFFmpeg() {
  try {
    await execFileAsync(getFFmpegPath(), ['-version']);
    return true;
  } catch (error) {
    return false;
  }
}

function runFFmpeg(args, options = {}) {
  const maxBuffer = options.maxBuffer || 32 * 1024 * 1024;
  if (!options.cwd && !options.onData && !options.ffmpegPath) {
    return execFileAsync(getFFmpegPath(), args, { maxBuffer });
  }

  return new Promise((resolve, reject) => {
    const child = spawn(options.ffmpegPath || getFFmpegPath(), args, { cwd: options.cwd, windowsHide: true });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let failure = null;
    let settled = false;
    const retain = (chunks, bytes, chunk, stream) => {
      const total = bytes + chunk.length;
      if (total > maxBuffer) {
        failure = new Error(`FFmpeg ${stream} output exceeded its ${maxBuffer} byte limit`);
        child.kill();
        return total;
      }
      chunks.push(chunk);
      return total;
    };

    child.stdout.on('data', chunk => {
      if (options.onData) {
        try {
          options.onData(chunk);
        } catch (error) {
          failure = error;
          child.kill();
        }
      } else {
        stdoutBytes = retain(stdout, stdoutBytes, chunk, 'standard output');
      }
    });
    child.stderr.on('data', chunk => { stderrBytes = retain(stderr, stderrBytes, chunk, 'standard error'); });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      const output = Buffer.concat(stdout).toString('utf8');
      const errors = Buffer.concat(stderr).toString('utf8');
      if (failure) return reject(failure);
      if (code !== 0) {
        const error = new Error(`FFmpeg failed: ${errors.trim().split(/\r?\n/).slice(-3).join(' ') || `exit code ${code}`}`);
        error.code = code;
        error.stdout = output;
        error.stderr = errors;
        return reject(error);
      }
      return resolve({ stdout: output, stderr: errors });
    });
  });
}

async function getMediaDuration(filePath) {
  try {
    const { stdout } = await execFileAsync(getFFprobePath(), [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', filePath
    ]);
    const duration = Number(String(stdout || '').trim());
    if (Number.isFinite(duration) && duration > 0) return duration;
  } catch (_error) {
    // ffmpeg-static does not bundle ffprobe; fall back to FFmpeg's input metadata.
  }

  try {
    await runFFmpeg(['-i', filePath]);
  } catch (error) {
    const match = String(error.stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
    if (match) {
      const duration = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
      if (Number.isFinite(duration) && duration > 0) return duration;
    }
  }
  throw new Error(`Could not determine media duration for ${filePath}`);
}

// Reads duration, size and streams from FFmpeg's own output, so it also works where
// ffprobe is missing (the bundled ffmpeg-static does not include it).
function parseMediaInfo(text) {
  const lines = String(text || '').split(/\r?\n/);
  const clock = match => (match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0);
  const duration = clock(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text));
  const videoIndex = lines.findIndex(line => /Stream #.*: Video:/.test(line) && !/attached pic/.test(line));
  const audio = lines.some(line => /Stream #.*: Audio:/.test(line));
  if (videoIndex < 0) return { duration, audio, video: false, width: 0, height: 0 };

  const videoLine = lines[videoIndex];
  const size = /,\s(\d{2,5})x(\d{2,5})(?=[,\s[]|$)/.exec(videoLine);
  const sar = /SAR (\d+):(\d+)/.exec(videoLine);
  let width = Number(size?.[1] || 0);
  let height = Number(size?.[2] || 0);
  if (sar && Number(sar[1]) && Number(sar[2])) width = Math.round(width * Number(sar[1]) / Number(sar[2]));
  // Phone videos are often stored sideways with a rotation flag that FFmpeg applies.
  const rest = lines.slice(videoIndex + 1);
  const next = rest.findIndex(line => /Stream #/.test(line));
  const details = rest.slice(0, next < 0 ? rest.length : next).join('\n');
  const rotation = Number((/rotation of (-?[\d.]+) degrees/.exec(details) || /rotate\s*:\s*(-?\d+)/.exec(details))?.[1] || 0);
  if (Math.abs(Math.round(rotation)) % 180 === 90) [width, height] = [height, width];
  return { duration, audio, video: width > 0 && height > 0, width, height };
}

async function probeMedia(filePath, ffmpegPath = getFFmpegPath()) {
  const report = async args => {
    try {
      const { stderr } = await execFileAsync(ffmpegPath, args, { maxBuffer: 8 * 1024 * 1024 });
      return stderr;
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(ffmpegInstallHint());
      return String(error.stderr || '');
    }
  };
  const info = parseMediaInfo(await report(['-hide_banner', '-i', filePath]));
  if (info.video && !info.duration) {
    // Browser recordings (WebM) often store no duration: read through the file to find it.
    const stderr = await report(['-hide_banner', '-i', filePath, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-']);
    const last = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].at(-1);
    if (last) info.duration = Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
  }
  return info;
}

function ffmpegInstallHint() {
  const hints = {
    win32: 'winget install Gyan.FFmpeg (then restart your terminal)',
    darwin: 'brew install ffmpeg',
    linux: 'sudo apt install ffmpeg (or your distro equivalent)'
  };

  const platformHint = hints[process.platform] || 'https://ffmpeg.org/download.html';
  return `FFmpeg not found. Install it with: ${platformHint} — or run "npm install" again to fetch the bundled ffmpeg-static binary, or set FFMPEG_PATH to your ffmpeg executable.`;
}

module.exports = { getFFmpegPath, getFFprobePath, getMediaDuration, checkFFmpeg, runFFmpeg, ffmpegInstallHint, parseMediaInfo, probeMedia };
