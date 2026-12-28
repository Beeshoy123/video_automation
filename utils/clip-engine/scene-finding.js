const { MIN_SECONDS, MAX_SECONDS } = require('./finding');

function findSceneMoments(scenes = [], videoDuration, maxClips = 10) {
  const ordered = scenes.slice().sort((a, b) => Number(a.position || 0) - Number(b.position || 0));
  const suggestions = [];
  let cursor = 0;
  let pending = [];
  let pendingStart = 0;
  let pendingDuration = 0;

  const add = (group, start, duration) => {
    if (duration < MIN_SECONDS || duration > MAX_SECONDS || start + duration > videoDuration + 0.05) return;
    const labels = group.map(scene => String(scene.label || '').trim()).filter(Boolean);
    suggestions.push({
      start: Number(start.toFixed(2)),
      duration: Number(duration.toFixed(2)),
      reason: labels.length === 1 ? `Scene: ${labels[0]}` : `Scenes: ${labels.join(', ')}`,
      score: 100
    });
  };
  const flushPending = () => {
    if (pendingDuration >= MIN_SECONDS) add(pending, pendingStart, pendingDuration);
    pending = [];
    pendingDuration = 0;
  };

  for (const scene of ordered) {
    const duration = Number(scene.duration);
    if (!Number.isFinite(duration) || duration <= 0) continue;

    if (duration > MAX_SECONDS) {
      flushPending();
      for (let offset = 0; offset + MIN_SECONDS <= duration; offset += MAX_SECONDS) {
        add([scene], cursor + offset, Math.min(MAX_SECONDS, duration - offset));
      }
    } else if (duration < MIN_SECONDS) {
      if (!pending.length) pendingStart = cursor;
      if (pendingDuration + duration > MAX_SECONDS) flushPending();
      if (!pending.length) pendingStart = cursor;
      pending.push(scene);
      pendingDuration += duration;
      if (pendingDuration >= MIN_SECONDS) flushPending();
    } else if (pending.length && pendingDuration + duration <= MAX_SECONDS) {
      pending.push(scene);
      pendingDuration += duration;
      flushPending();
    } else {
      flushPending();
      add([scene], cursor, duration);
    }
    cursor += duration;
  }
  flushPending();
  return suggestions.slice(0, Math.max(1, Number(maxClips) || 10));
}

module.exports = { findSceneMoments };
