const FRAME_WIDTH = 96;
const FRAME_HEIGHT = 48;
const FRAME_BYTES = FRAME_WIDTH * FRAME_HEIGHT;
const SAMPLE_RATE = 2;
const STABLE_SECONDS = 2;
const MAX_FRAME_DIFFERENCE = 8;

function frameDifference(first, second) {
  let difference = 0;
  for (let index = 0; index < FRAME_BYTES; index += 1) difference += Math.abs(first[index] - second[index]);
  return difference / FRAME_BYTES;
}

function hasScoreSignal(pixels) {
  let sum = 0;
  let squaredSum = 0;
  let edges = 0;
  for (let y = 0; y < FRAME_HEIGHT; y += 1) {
    for (let x = 0; x < FRAME_WIDTH; x += 1) {
      const index = y * FRAME_WIDTH + x;
      const value = pixels[index];
      sum += value;
      squaredSum += value * value;
      if (x > 0 && Math.abs(value - pixels[index - 1]) >= 30) edges += 1;
      if (y > 0 && Math.abs(value - pixels[index - FRAME_WIDTH]) >= 30) edges += 1;
    }
  }
  const mean = sum / FRAME_BYTES;
  const variance = squaredSum / FRAME_BYTES - mean * mean;
  return variance >= 100 && edges / (FRAME_BYTES * 2) >= 0.002;
}

function blendFrames(previous, next, count) {
  const blended = Buffer.allocUnsafe(FRAME_BYTES);
  for (let index = 0; index < FRAME_BYTES; index += 1) {
    blended[index] = Math.round((previous[index] * count + next[index]) / (count + 1));
  }
  return blended;
}

class StableScoreDetector {
  constructor({ stableSeconds = STABLE_SECONDS, sampleRate = SAMPLE_RATE, maxDifference = MAX_FRAME_DIFFERENCE } = {}) {
    this.stableSeconds = stableSeconds;
    this.requiredFrames = Math.ceil(stableSeconds * sampleRate) + 1;
    this.maxDifference = maxDifference;
    this.baseline = null;
    this.baselineCount = 0;
    this.candidate = null;
    this.changes = [];
  }

  push(pixels, time) {
    if (pixels.length !== FRAME_BYTES || !hasScoreSignal(pixels)) return;
    if (!this.baseline) {
      if (!this.candidate || frameDifference(this.candidate.pixels, pixels) > this.maxDifference) {
        this.candidate = { pixels: Buffer.from(pixels), count: 1, start: time };
      } else {
        this.candidate.pixels = blendFrames(this.candidate.pixels, pixels, this.candidate.count);
        this.candidate.count += 1;
        if (this.isStable(this.candidate, time)) {
          this.baseline = this.candidate.pixels;
          this.baselineCount = this.candidate.count;
          this.candidate = null;
        }
      }
      return;
    }

    if (frameDifference(this.baseline, pixels) <= this.maxDifference) {
      this.baseline = blendFrames(this.baseline, pixels, this.baselineCount);
      this.baselineCount += 1;
      this.candidate = null;
      return;
    }
    if (!this.candidate || frameDifference(this.candidate.pixels, pixels) > this.maxDifference) {
      this.candidate = { pixels: Buffer.from(pixels), count: 1, start: time };
    } else {
      this.candidate.pixels = blendFrames(this.candidate.pixels, pixels, this.candidate.count);
      this.candidate.count += 1;
      if (this.isStable(this.candidate, time)) {
        const difference = frameDifference(this.baseline, this.candidate.pixels);
        this.changes.push({
          time: this.candidate.start,
          score: Math.min(100, Math.max(1, Math.round(50 + difference * 2)))
        });
        this.baseline = this.candidate.pixels;
        this.baselineCount = this.candidate.count;
        this.candidate = null;
      }
    }
  }

  isStable(candidate, time) {
    return candidate.count >= this.requiredFrames && time - candidate.start >= this.stableSeconds;
  }
}

function findStableChanges(frames, options) {
  const detector = new StableScoreDetector(options);
  for (const frame of frames) detector.push(frame.pixels, frame.time);
  return detector.changes;
}

function scoreChangeSuggestions(changes, videoDuration, { leadIn = 17, clipDuration = 25, maxClips = 10 } = {}) {
  return changes
    .map(change => ({ ...change, start: Math.max(0, change.time - leadIn) }))
    .filter(change => change.start + clipDuration <= videoDuration + 0.05)
    .slice(0, maxClips)
    .map(change => ({
      start: Number(change.start.toFixed(2)),
      duration: clipDuration,
      reason: `Score change near ${change.time.toFixed(1)}s.`,
      score: change.score
    }));
}

function validateBox(box, width, height) {
  const values = ['x', 'y', 'width', 'height'].map(key => Number(box?.[key]));
  const [x, y, boxWidth, boxHeight] = values;
  if (!values.every(Number.isFinite) || x < 0 || y < 0 || boxWidth <= 0 || boxHeight <= 0 || x + boxWidth > 1 || y + boxHeight > 1) {
    throw Object.assign(new Error('Draw a score box fully inside the video preview.'), { status: 400 });
  }
  const crop = {
    x: Math.floor(x * width),
    y: Math.floor(y * height),
    width: Math.max(1, Math.ceil(boxWidth * width)),
    height: Math.max(1, Math.ceil(boxHeight * height))
  };
  if (crop.width < 16 || crop.height < 8 || crop.x + crop.width > width || crop.y + crop.height > height) {
    throw Object.assign(new Error('Make the score box a little larger and keep it inside the video.'), { status: 400 });
  }
  return crop;
}

async function findScoreMoments({ filePath, box, width, height, duration, run, maxClips = 10 }) {
  const crop = validateBox(box, width, height);
  const detector = new StableScoreDetector();
  let pending = Buffer.alloc(0);
  let frameIndex = 0;
  await run([
    '-v', 'error', '-i', filePath,
    '-vf', `fps=${SAMPLE_RATE},crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},scale=${FRAME_WIDTH}:${FRAME_HEIGHT}:flags=area,format=gray`,
    '-an', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'
  ], {
    onData: chunk => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= FRAME_BYTES) {
        detector.push(pending.subarray(0, FRAME_BYTES), frameIndex / SAMPLE_RATE);
        pending = pending.subarray(FRAME_BYTES);
        frameIndex += 1;
      }
    }
  });
  return scoreChangeSuggestions(detector.changes, duration, { maxClips });
}

module.exports = {
  findStableChanges,
  scoreChangeSuggestions,
  findScoreMoments,
  validateBox,
  StableScoreDetector,
  FRAME_WIDTH,
  FRAME_HEIGHT
};
