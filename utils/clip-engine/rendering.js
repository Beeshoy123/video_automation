const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const framing = require('./framing');
const { buildAss } = require('./captions');
const geometry = require('../../dashboard/clip-geometry');

const LOUDNESS_FILTER = 'loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000';

function escapeFilterPath(value) {
  return String(value).replaceAll('\\', '/').replaceAll(':', '\\:').replaceAll("'", "\\'");
}

function panExpression(keyframes) {
  const first = keyframes[0];
  return `${first.panX}${keyframes.slice(1).map((keyframe, index) => {
    const previous = keyframes[index];
    const delta = keyframe.time - previous.time;
    return `+(${keyframe.panX - previous.panX})*clip((t-${previous.time.toFixed(3)})/${delta.toFixed(3)}\\,0\\,1)`;
  }).join('')}`;
}

function buildFilter(source, settings, { assFile, fontsDir, logoInput = false }) {
  let chain;
  if (settings.layout === 'stacked') {
    const foregroundHeight = Math.round(framing.OUTPUT_HEIGHT * 0.58);
    const y = Math.round(framing.OUTPUT_HEIGHT * 0.1);
    chain = `[0:v]split[back][front];`
      + `[back]scale=${framing.OUTPUT_WIDTH}:${framing.OUTPUT_HEIGHT}:force_original_aspect_ratio=increase,crop=${framing.OUTPUT_WIDTH}:${framing.OUTPUT_HEIGHT},boxblur=28:3[bg];`
      + `[front]scale=${framing.OUTPUT_WIDTH}:${foregroundHeight}:force_original_aspect_ratio=decrease[fg];`
      + `[bg][fg]overlay=(W-w)/2:${y}`;
  } else {
    const frame = framing.frame(source.width, source.height, settings);
    const cropX = settings.layout === 'fill' && settings.faceKeyframes?.length
      ? `'((in_w-out_w)*(${panExpression(settings.faceKeyframes)}/100))'`
      : frame.cropX;
    const picture = `scale=${frame.width}:${frame.height},crop=${frame.cropWidth}:${frame.cropHeight}:${cropX}:${frame.cropY}`;
    if (settings.layout === 'blur') {
      chain = '[0:v]split[back][front];'
        + '[back]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,gblur=sigma=11,colorchannelmixer=rr=0.55:gg=0.55:bb=0.55,scale=1080:1920[bg];'
        + `[front]${picture}[fg];[bg][fg]overlay=${frame.padX}:${frame.padY}`;
    } else {
      chain = `[0:v]${picture}`;
      if (frame.cropWidth < framing.OUTPUT_WIDTH || frame.cropHeight < framing.OUTPUT_HEIGHT) chain += `,pad=1080:1920:${frame.padX}:${frame.padY}:black`;
    }
  }
  chain += ',setsar=1,fps=30';
  if (settings.progressBar) {
    chain += `,drawbox=x=0:y=1904:w=1080:h=16:color=white@0.22:t=fill[base];color=c=0xff3b5c:s=1080x16:r=30:d=${settings.duration}[bar];`
      + `[base][bar]overlay=x='-1080+1080*t/${settings.duration}':y=1904:shortest=1`;
  }
  const subtitles = `${chain},subtitles='${escapeFilterPath(assFile)}':fontsdir='${escapeFilterPath(fontsDir)}',format=yuv420p`;
  return logoInput
    ? `${subtitles}[base];[1:v]scale=260:180:force_original_aspect_ratio=decrease,format=rgba,pad=260:180:(ow-iw)/2:(oh-ih)/2:color=0x00000000[logo];[base][logo]overlay=W-w-42:42:shortest=1[out]`
    : `${subtitles}[out]`;
}

// Cuts the kept parts out of the input and joins them, ahead of the framing filters.
function joinParts(parts, hasAudio) {
  const labels = name => parts.map((_part, index) => `[${name}${index}]`).join('');
  let graph = `[0:v]split=${parts.length}${labels('pv')};`;
  if (hasAudio) graph += `[0:a]asplit=${parts.length}${labels('pa')};`;
  parts.forEach(([from, to], index) => {
    const range = `start=${from.toFixed(3)}:end=${to.toFixed(3)}`;
    graph += `[pv${index}]trim=${range},setpts=PTS-STARTPTS[v${index}];`;
    // A very short fade on each side stops the joins from clicking.
    if (hasAudio) graph += `[pa${index}]atrim=${range},asetpts=PTS-STARTPTS,afade=t=in:d=0.01,afade=t=out:st=${Math.max(0, to - from - 0.01).toFixed(3)}:d=0.01[a${index}];`;
  });
  const inputs = parts.map((_part, index) => `[v${index}]${hasAudio ? `[a${index}]` : ''}`).join('');
  return `${graph}${inputs}concat=n=${parts.length}:v=1:a=${hasAudio ? 1 : 0}[joined]${hasAudio ? '[sound]' : ''};`;
}

// The clip-relative stretches that stay after the cuts.
function keptParts(merged, start, duration) {
  const edges = [0, ...merged.flatMap(cut => [cut.start - start, cut.end - start]), duration];
  return Array.from({ length: edges.length / 2 }, (_unused, index) => [edges[index * 2], edges[index * 2 + 1]])
    .filter(([from, to]) => to - from > 0.01);
}

async function removeLeftovers(folder) {
  const names = await fs.promises.readdir(folder);
  await Promise.all(names.filter(name => /\.(part\.mp4|ass)$/.test(name))
    .map(name => fs.promises.rm(path.join(folder, name), { force: true })));
}

async function renderClip({ sourceId, source, settings, folder, fontsDir, run, onProgress }) {
  const file = `clip-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.mp4`;
  const assFile = file.replace('.mp4', '.ass');
  const partFile = file.replace('.mp4', '.part.mp4');
  await removeLeftovers(folder);
  const merged = framing.mergeCuts(settings.cuts, settings.start, settings.duration);
  const parts = keptParts(merged, settings.start, settings.duration);
  const length = merged.length ? Number(parts.reduce((total, [from, to]) => total + to - from, 0).toFixed(3)) : settings.duration;
  const output = merged.length
    ? {
      ...settings,
      duration: length,
      captions: framing.tightenCaptions(settings.captions, settings.cuts, merged),
      ...(settings.faceKeyframes?.length && {
        faceKeyframes: geometry.remapPanKeyframes(settings.faceKeyframes, settings.start, merged)
      })
    }
    : settings;
  const hasAudio = Boolean(source.hasAudio);
  await fs.promises.writeFile(path.join(folder, assFile), buildAss({ ...output, startSeconds: settings.start }));
  const fontsPath = path.relative(folder, fontsDir).replaceAll('\\', '/');
  let filter = buildFilter(source, output, { assFile, fontsDir: fontsPath, logoInput: Boolean(settings.logoPath) });
  if (merged.length) {
    filter = joinParts(parts, hasAudio) + filter.replace('[0:v]', '[joined]');
    if (hasAudio) filter += `;[sound]${LOUDNESS_FILTER}[normalized]`;
  } else if (hasAudio) {
    filter += `;[0:a:0]${LOUDNESS_FILTER}[normalized]`;
  }
  const args = [
    '-y', '-v', 'error', '-nostats', '-progress', 'pipe:1',
    '-ss', String(settings.start), '-t', String(settings.duration), '-i', source.file,
    ...(settings.logoPath ? ['-loop', '1', '-i', settings.logoPath] : []),
    '-filter_complex', filter,
    '-map', '[out]', '-map', hasAudio ? '[normalized]' : '0:a:0?', '-map_metadata', '-1', '-t', String(length),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', partFile
  ];
  try {
    await run(args, {
      cwd: folder,
      onData: chunk => {
        const times = [...String(chunk).matchAll(/out_time_us=(\d+)/g)];
        if (times.length && onProgress) onProgress(Math.min(99, Math.round(Number(times.at(-1)[1]) / 1e4 / length)));
      }
    });
    await fs.promises.rename(path.join(folder, partFile), path.join(folder, file));
  } catch (error) {
    await fs.promises.rm(path.join(folder, partFile), { force: true });
    throw error;
  } finally {
    await fs.promises.rm(path.join(folder, assFile), { force: true });
  }
  return { sourceId, file, start: settings.start, duration: length };
}

async function frameThumbnail({ filePath, time, run }) {
  const chunks = [];
  let bytes = 0;
  await run([
    '-v', 'error', '-ss', String(Math.max(0, time)), '-i', filePath,
    '-frames:v', '1', '-vf', 'scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,format=yuvj420p',
    '-q:v', '7', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'
  ], {
    onData: chunk => {
      bytes += chunk.length;
      if (bytes > 256 * 1024) throw new Error('FFmpeg thumbnail output exceeded its size limit');
      chunks.push(chunk);
    }
  });
  if (!bytes) throw new Error('FFmpeg did not return a thumbnail frame');
  return `data:image/jpeg;base64,${Buffer.concat(chunks).toString('base64')}`;
}

module.exports = { LOUDNESS_FILTER, buildFilter, panExpression, removeLeftovers, renderClip, frameThumbnail };
