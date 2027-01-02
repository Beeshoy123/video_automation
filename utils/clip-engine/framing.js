const geometry = require('../../dashboard/clip-geometry');

const SAFE_MARGINS = Object.freeze({ left: 0.08, right: 0.08, top: 0.08, bottom: 0.2 });

function safeArea(margins = SAFE_MARGINS) {
  if (!margins || ['left', 'right', 'top', 'bottom'].some(key =>
    !Number.isFinite(margins[key]) || margins[key] < 0 || margins[key] >= 0.5) ||
    margins.left + margins.right >= 1 || margins.top + margins.bottom >= 1) {
    throw new RangeError('Safe margins must be finite fractions that leave a visible area');
  }
  const left = Math.round(margins.left * geometry.OUTPUT_WIDTH);
  const right = Math.round(margins.right * geometry.OUTPUT_WIDTH);
  const top = Math.round(margins.top * geometry.OUTPUT_HEIGHT);
  const bottom = Math.round(margins.bottom * geometry.OUTPUT_HEIGHT);
  return {
    x: left,
    y: top,
    width: geometry.OUTPUT_WIDTH - left - right,
    height: geometry.OUTPUT_HEIGHT - top - bottom,
    left,
    top,
    right: geometry.OUTPUT_WIDTH - right,
    bottom: geometry.OUTPUT_HEIGHT - bottom
  };
}

function centerCrop(sourceWidth, sourceHeight, { zoom = 1 } = {}) {
  return geometry.frame(sourceWidth, sourceHeight, { layout: 'fill', zoom, panX: 50 });
}

function speakerCrop(sourceWidth, sourceHeight, speaker, { zoom = 1, safeMargins = SAFE_MARGINS } = {}) {
  const frame = centerCrop(sourceWidth, sourceHeight, { zoom });
  const box = typeof speaker === 'number'
    ? { x: speaker, width: 0 }
    : speaker;
  if (!box || !Number.isFinite(box.x) || !Number.isFinite(box.width) ||
    box.x < 0 || box.width < 0 || box.x + box.width > 1) {
    throw new RangeError('Speaker must be a normalized x position or an in-bounds { x, width } box');
  }

  const maxCropX = Math.max(0, frame.width - frame.cropWidth);
  const safe = safeArea(safeMargins);
  const safeLeft = safe.left;
  const safeRight = safe.right;
  const speakerLeft = box.x * frame.width;
  const speakerRight = (box.x + box.width) * frame.width;
  const minCropX = speakerRight - safeRight;
  const maxSafeCropX = speakerLeft - safeLeft;
  const centeredCropX = (speakerLeft + speakerRight) / 2 - geometry.OUTPUT_WIDTH / 2;
  const allowedMin = Math.max(0, minCropX);
  const allowedMax = Math.min(maxCropX, maxSafeCropX);
  const cropX = allowedMin <= allowedMax
    ? Math.max(allowedMin, Math.min(allowedMax, centeredCropX))
    : Math.max(0, Math.min(maxCropX, centeredCropX));
  const panX = maxCropX ? cropX / maxCropX * 100 : 50;
  return { ...geometry.frame(sourceWidth, sourceHeight, { layout: 'fill', zoom, panX }), panX };
}

module.exports = {
  ...geometry,
  SAFE_MARGINS,
  safeArea,
  centerCrop,
  speakerCrop
};
