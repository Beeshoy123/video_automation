// ENGINE: FFmpeg & Cut · used by: Clip to Shorts
// Fetch a YouTube video onto this computer with yt-dlp, so it can be clipped like an upload.
// yt-dlp is not bundled: install it once (Windows: winget install yt-dlp.yt-dlp).
const path = require('path');
const { spawn } = require('child_process');

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'];
const TIMEOUT_MS = 30 * 60 * 1000;
const INSTALL_HINT = 'yt-dlp is not installed. On Windows run "winget install yt-dlp.yt-dlp", then restart the terminal and the app.';

const invalid = (message, status = 400) => Object.assign(new Error(message), { status });

// Only the video id is kept, so nothing else the person pasted reaches the downloader.
function youtubeUrl(input) {
  const text = String(input || '').trim();
  let url;
  try { url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch (_error) { url = null; }
  let id = null;
  if (url?.hostname === 'youtu.be') id = url.pathname.split('/')[1];
  else if (url && HOSTS.includes(url.hostname)) {
    const [, first, second] = url.pathname.split('/');
    if (first === 'watch') id = url.searchParams.get('v');
    else if (['shorts', 'live', 'embed'].includes(first)) id = second;
  }
  if (!VIDEO_ID.test(id || '')) throw invalid('Paste a link to one YouTube video, like https://youtu.be/…');
  return `https://www.youtube.com/watch?v=${id}`;
}

function downloadArgs(url, folder, { maxBytes, ffmpegPath } = {}) {
  const args = [
    '--ignore-config', '--no-playlist', '--match-filters', '!is_live',
    // YouTube needs a JavaScript runtime. The app already runs on Node, so use it.
    '--js-runtimes', `node:${process.execPath}`,
    '-f', 'bv*+ba/b', '-S', 'res:1080,vcodec:h264,acodec:m4a', '--merge-output-format', 'mp4',
    '--no-simulate', '--print', 'before_dl:TITLE:%(title)s',
    '--print', 'before_dl:HEATMAP:%(heatmap)j',
    '--progress', '--newline', '--progress-template', 'download:PCT:%(progress._percent_str)s',
    '-o', path.join(folder, 'source.%(ext)s')
  ];
  if (maxBytes) args.push('--max-filesize', String(Math.floor(maxBytes)));
  if (ffmpegPath && path.isAbsolute(ffmpegPath)) args.push('--ffmpeg-location', ffmpegPath);
  args.push('--', url);
  return args;
}

function parseHeatmap(value) {
  try {
    const heatmap = JSON.parse(value);
    if (!Array.isArray(heatmap) || !heatmap.length || !heatmap.every(item =>
      item && Number.isFinite(item.start_time) && item.start_time >= 0 &&
      Number.isFinite(item.end_time) && item.end_time > item.start_time &&
      Number.isFinite(item.value) && item.value >= 0
    )) return null;
    return heatmap.map(({ start_time, end_time, value: score }) => ({ start_time, end_time, value: score }));
  } catch (_error) {
    return null;
  }
}

function friendlyError(errors) {
  const line = errors.split('\n').filter(text => text.startsWith('ERROR:')).at(-1) || errors.trim().split('\n').at(-1) || '';
  if (/no such option/i.test(errors)) return 'Your yt-dlp is too old. Update it with "winget upgrade yt-dlp.yt-dlp".';
  if (/not a bot/i.test(line)) return "YouTube is blocking this server's download. Download the video yourself and upload the file.";
  if (/private video|\bsign in\b|\blog ?in\b|members[- ]only|\bage[- ]restricted\b|confirm your age/i.test(line)) return 'YouTube wants a sign-in for this video (private, members-only or age-restricted). Download it yourself and upload the file.';
  return `YouTube download failed: ${line.replace(/^ERROR:\s*/, '').slice(0, 220) || 'unknown error'}. Updating yt-dlp often fixes this.`;
}

// command is [program, ...leading arguments]; tests swap in a stand-in downloader.
function download(url, folder, { command, onProgress, timeoutMs = TIMEOUT_MS, ...options } = {}) {
  const [program, ...leading] = command || [process.env.YTDLP_PATH || 'yt-dlp'];
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...leading, ...downloadArgs(url, folder, options)], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' } // keeps non-English titles readable on Windows
    });
    let title = '';
    let heatmap = null;
    let errors = '';
    let pending = '';
    let best = 0;
    let timedOut = false;
    const handleLine = line => {
      if (line.startsWith('TITLE:')) title = line.slice(6).trim();
      if (line.startsWith('HEATMAP:')) heatmap = parseHeatmap(line.slice(8).trim());
      const percent = /^PCT:\s*([\d.]+)%/.exec(line);
      // Picture and sound download one after the other, so never let the bar go backwards.
      if (percent) {
        best = Math.max(best, Math.min(99, Math.round(Number(percent[1]))));
        onProgress?.(best);
      }
    };
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) handleLine(line);
    });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
    child.on('error', error => {
      clearTimeout(timer);
      reject(error.code === 'ENOENT' ? invalid(INSTALL_HINT, 503) : error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (pending) handleLine(pending);
      if (timedOut) return reject(new Error('The download took too long and was stopped.'));
      if (code !== 0) return reject(new Error(friendlyError(errors)));
      return resolve({ title, heatmap });
    });
  });
}

module.exports = { youtubeUrl, downloadArgs, parseHeatmap, friendlyError, download };

