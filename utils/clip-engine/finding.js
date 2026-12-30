const BIN_SECONDS = 0.5;
const SAMPLE_RATE = 8000;
const MIN_SECONDS = 5;
const MAX_SECONDS = 60;

const clamp = (value, min, max, fallback) => {
  const number = value === undefined || value === null || value === '' ? NaN : Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

function findLoudMoments(levels, duration, clipSeconds = 30, maxClips = 5) {
  const length = Math.min(duration, clamp(clipSeconds, MIN_SECONDS, MAX_SECONDS, 30));
  const loudest = levels.reduce((max, level) => Math.max(max, level), 0);
  if (!loudest || !(duration > 0)) return [];
  const size = Math.min(levels.length, Math.max(1, Math.round(length / BIN_SECONDS)));
  const sums = [0];
  for (const level of levels) sums.push(sums[sums.length - 1] + level);
  const candidates = [];
  const leadIn = Math.min(17, length * 17 / 30);
  for (let index = 0; index + size <= levels.length; index += 1) {
    let peak = 0;
    let peakIndex = index;
    for (let offset = index; offset < index + size; offset += 1) {
      if (levels[offset] > peak) {
        peak = levels[offset];
        peakIndex = offset;
      }
    }
    const peakTime = peakIndex * BIN_SECONDS;
    const start = Math.min(Math.max(0, peakTime - leadIn), Math.max(0, duration - length));
    candidates.push({ start, peakTime, score: ((sums[index + size] - sums[index]) / size) * 0.65 + peak * 0.35 });
  }
  candidates.sort((a, b) => b.score - a.score || a.start - b.start);
  const chosen = [];
  for (const candidate of candidates) {
    if (chosen.length >= maxClips || candidate.score <= 0) break;
    if (chosen.some(other => Math.abs(other.start - candidate.start) < length - 0.001)) continue;
    chosen.push(candidate);
  }
  const top = chosen.length ? chosen[0].score : 1;
  return chosen.filter(window => window.score >= top * 0.1).map(window => ({
    start: Number(window.start.toFixed(2)),
    duration: Number(length.toFixed(2)),
    reason: `Loudness peak near ${window.peakTime.toFixed(1)}s; includes about ${Math.round(leadIn)} seconds of lead-in.`,
    score: Math.round((window.score / top) * 100),
    loudness: Math.round((window.score / top) * 100)
  }));
}

const suggestWindows = findLoudMoments;

function findReplayedMoments(heatmap, duration, clipSeconds = 30, maxClips = 5) {
  const length = Math.min(duration, clamp(clipSeconds, MIN_SECONDS, MAX_SECONDS, 30));
  const minStart = 10;
  const maxStart = duration - length;
  if (!(duration > minStart) || maxStart < minStart || !Array.isArray(heatmap)) return [];
  const intervals = heatmap.filter(item =>
    item && Number.isFinite(item.start_time) && item.start_time >= 0 &&
    Number.isFinite(item.end_time) && item.end_time > item.start_time &&
    Number.isFinite(item.value) && item.value > 0
  );
  if (!intervals.length) return [];
  const starts = new Set([minStart, maxStart]);
  const addStart = value => starts.add(Math.min(maxStart, Math.max(minStart, value)));
  for (const item of intervals) {
    addStart(item.start_time);
    addStart(item.end_time);
    addStart(item.start_time - length);
    addStart(item.end_time - length);
  }
  const candidates = [...starts].map(start => {
    let score = 0;
    let peakValue = 0;
    let peakTime = start;
    for (const item of intervals) {
      const overlap = Math.max(0, Math.min(start + length, item.end_time) - Math.max(start, item.start_time));
      score += overlap * item.value;
      if (overlap && item.value > peakValue) {
        peakValue = item.value;
        peakTime = Math.max(start, item.start_time) + overlap / 2;
      }
    }
    return { start, score: score / length, peakTime };
  }).filter(candidate => candidate.score > 0);
  candidates.sort((a, b) => b.score - a.score || a.start - b.start);
  const chosen = [];
  for (const candidate of candidates) {
    if (chosen.length >= maxClips) break;
    if (chosen.some(other => Math.abs(other.start - candidate.start) < length - 0.001)) continue;
    chosen.push(candidate);
  }
  const top = chosen.length ? chosen[0].score : 1;
  return chosen.map(window => ({
    start: Number(window.start.toFixed(2)),
    duration: Number(length.toFixed(2)),
    reason: `YouTube replay peak near ${window.peakTime.toFixed(1)}s.`,
    score: Math.round((window.score / top) * 100),
    loudness: Math.round((window.score / top) * 100)
  }));
}

function findCameraCutMoments(duration, cameraCuts = [], limit = 20) {
  if (!(duration >= 10)) return [];
  const anchors = [...new Set(cameraCuts.map(Number))]
    .filter(value => Number.isFinite(value) && value >= 0 && value < duration)
    .sort((a, b) => a - b);
  const windows = [];
  for (let index = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index];
    const start = Math.min(anchor, duration - 10);
    const previous = windows[windows.length - 1];
    if (previous && start < previous.start + previous.duration) continue;
    const nextCut = anchors[index + 1] ?? duration;
    const length = Math.min(30, Math.max(10, nextCut - start), duration - start);
    windows.push({
      start: Number(start.toFixed(3)),
      duration: Number(length.toFixed(3)),
      reason: `Camera cut near ${anchor.toFixed(1)}s.`,
      score: 100
    });
  }
  if (windows.length <= limit) return windows;
  return Array.from({ length: limit }, (_, index) => windows[Math.floor(index * windows.length / limit)]);
}

function downsample(levels, points = 240) {
  if (levels.length <= points) return levels.map(level => Number(level.toFixed(4)));
  return Array.from({ length: points }, (_, index) => {
    const from = Math.floor(index * levels.length / points);
    const to = Math.max(from + 1, Math.floor((index + 1) * levels.length / points));
    return Number(Math.max(...levels.slice(from, to)).toFixed(4));
  });
}

async function audioLevels(filePath, run) {
  const samplesPerBin = SAMPLE_RATE * BIN_SECONDS;
  const levels = [];
  let sum = 0;
  let count = 0;
  let carry = null;
  await run(['-v', 'error', '-i', filePath, '-map', '0:a:0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', '-'], {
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

module.exports = { findLoudMoments, findReplayedMoments, findCameraCutMoments, suggestWindows, downsample, audioLevels, MIN_SECONDS, MAX_SECONDS, BIN_SECONDS };
