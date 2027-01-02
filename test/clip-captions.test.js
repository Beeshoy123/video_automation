const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const captions = require('../utils/clip-captions');
const engineCaptions = require('../utils/clip-engine/captions');
const { FONTS } = require('../dashboard/clip-geometry');

test('legacy caption module delegates all exports to the clip engine', () => {
  assert.deepEqual(Object.keys(captions), Object.keys(engineCaptions));
  for (const name of Object.keys(engineCaptions)) {
    assert.equal(captions[name], engineCaptions[name]);
  }
});

test('SRT and word-timed ASS retain caption timing', () => {
  const entries = [{
    start: 1,
    end: 3,
    text: 'Hello world',
    wordStarts: [1, 2]
  }];
  assert.equal(captions.captionsToSrt(entries),
    '1\n00:00:01,000 --> 00:00:03,000\nHello world\n');
  const ass = captions.buildAss({ duration: 4, captions: entries });
  assert.match(ass, /Dialogue: 0,0:00:01\.00,0:00:02\.00,Caption/);
  assert.match(ass, /Dialogue: 0,0:00:02\.00,0:00:03\.00,Caption/);
});

test('ASS escapes subtitle controls and keeps captions inside the mobile safe area', () => {
  const ass = captions.buildAss({
    duration: 3,
    captionStyle: 'outline',
    captions: [{ start: 0, end: 2, y: 100, text: 'Hi {\\pos(0,0)} C:\\clip & [ok]' }]
  });
  assert.match(ass, /HI \(\/POS\(0,0\)\) C:\/CLIP & \[OK\]/);
  assert.doesNotMatch(ass, /\{\\POS\(0,0\)\}/);

  const position = Number(ass.match(/\\pos\(540,(\d+)\)/)[1]);
  const safe = require('../utils/clip-engine/framing').safeArea();
  const textMargin = Math.round(68 * FONTS.latin.box / 2);
  assert.ok(position <= safe.bottom - textMargin);
});

test('empty captions produce empty SRT and no ASS dialogue events', () => {
  assert.equal(captions.captionsToSrt([]), '');
  const ass = captions.buildAss({ duration: 5, captions: [] });
  assert.equal(ass.includes('Dialogue:'), false);
});

test('Arabic captions use the bundled Arabic font', () => {
  const ass = captions.buildAss({
    duration: 2,
    captions: [{ start: 0, end: 1, text: 'مرحبا' }]
  });
  assert.match(ass, /\\fnNoto Sans Arabic/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'dashboard', 'fonts', FONTS.arabic.file)));
});
