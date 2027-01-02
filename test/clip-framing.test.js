const test = require('node:test');
const assert = require('node:assert/strict');
const framing = require('../utils/clip-engine/framing');
const geometry = require('../dashboard/clip-geometry');

test('framing retains 9:16 geometry and compatible center and speaker crop coordinates', () => {
  const center = framing.centerCrop(1920, 1080);
  const dashboardCenter = geometry.frame(1920, 1080, { layout: 'fill', panX: 50 });
  assert.deepEqual(center, dashboardCenter);

  const speaker = framing.speakerCrop(1920, 1080, 0.9);
  const expected = geometry.frame(1920, 1080, { layout: 'fill', panX: speaker.panX });
  assert.deepEqual({ ...speaker, panX: undefined }, { ...expected, panX: undefined });
  const speakerOutputX = 0.9 * speaker.width - speaker.cropX;
  assert.ok(speakerOutputX >= framing.safeArea().left);
  assert.ok(speakerOutputX <= framing.safeArea().right);
  const edgeSpeaker = framing.speakerCrop(1920, 1080, 1);
  assert.equal(edgeSpeaker.panX, 100);
  assert.equal(edgeSpeaker.cropX, edgeSpeaker.width - edgeSpeaker.cropWidth);
  assert.deepEqual(framing.safeArea(), {
    x: 86, y: 154, width: 908, height: 1382,
    left: 86, top: 154, right: 994, bottom: 1536
  });
});

test('framing rejects invalid dimensions, zoom, speaker positions, and safe margins', () => {
  for (const [width, height] of [[0, 720], [-1, 720], [1280, 0], [1280, Infinity], [NaN, 720], [1, Number.MIN_VALUE]]) {
    assert.throws(() => framing.frame(width, height), RangeError);
  }
  assert.throws(() => framing.frame(1280, 720, { zoom: 0 }), RangeError);
  assert.throws(() => framing.speakerCrop(1280, 720, 1.01), RangeError);
  assert.throws(() => framing.speakerCrop(1280, 720, { x: 0.8, width: 0.3 }), RangeError);
  assert.throws(() => framing.safeArea({ ...framing.SAFE_MARGINS, bottom: 1 }), RangeError);
});

test('extreme but valid aspect ratios produce finite 9:16 crop coordinates', () => {
  for (const [width, height] of [[1_000_000, 1], [1, 1_000_000], [1080, 1920]]) {
    const result = framing.frame(width, height, { layout: 'fill', panX: 100 });
    for (const coordinate of Object.values(result)) {
      if (typeof coordinate === 'number') assert.ok(Number.isFinite(coordinate));
    }
    assert.equal(result.cropWidth, 1080);
    assert.equal(result.cropHeight, 1920);
    assert.ok(result.cropX >= 0);
    assert.ok(result.cropY >= 0);
  }
});
