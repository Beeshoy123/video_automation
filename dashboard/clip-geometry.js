// ===== ROOM 2 · CLIP TO SHORTS · shared 9:16 framing math =====
// Used by the browser preview AND the FFmpeg render, so both place the picture the same way.
(function share(target) {
  const OUTPUT_WIDTH = 1080;
  const OUTPUT_HEIGHT = 1920;
  const LAYOUTS = ['fill', 'blur', 'fit'];
  // box: line height as a share of the font size (the font's own metrics, which the export uses).
  // drop: how far below the line's middle the preview draws the text.
  const FONTS = {
    latin: { name: 'Be Vietnam Pro', preview: 'Be Vietnam Pro', file: 'BeVietnamPro-Bold.ttf', box: 1.526, drop: 0.25 },
    arabic: { name: 'Noto Sans Arabic', preview: 'Clip Arabic', file: 'NotoSansArabic-Bold.ttf', box: 2.169, drop: 0.06 }
  };
  const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFC]/;
  const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFEFC]/;
  const fontFor = text => (ARABIC.test(text) ? FONTS.arabic : FONTS.latin);
  const even = value => Math.max(2, 2 * Math.round(value / 2));

  // layout: fill (crop to 9:16), blur or fit (whole picture, blurred or black around it).
  // panX 0-100 moves left to right. zoom 1-2 enlarges the picture.
  function frame(sourceWidth, sourceHeight, { layout = 'fill', zoom = 1, panX = 50 } = {}) {
    const fill = layout === 'fill';
    const pick = fill ? Math.max : Math.min;
    const scale = pick(OUTPUT_WIDTH / sourceWidth, OUTPUT_HEIGHT / sourceHeight) * zoom;
    let width = even(sourceWidth * scale);
    let height = even(sourceHeight * scale);
    if (fill) {
      width = Math.max(OUTPUT_WIDTH, width);
      height = Math.max(OUTPUT_HEIGHT, height);
    }
    const pan = Math.min(100, Math.max(0, panX)) / 100;
    return {
      width,
      height,
      cropWidth: Math.min(width, OUTPUT_WIDTH),
      cropHeight: Math.min(height, OUTPUT_HEIGHT),
      cropX: Math.round(Math.max(0, width - OUTPUT_WIDTH) * pan),
      cropY: Math.round(Math.max(0, height - OUTPUT_HEIGHT) / 2),
      padX: Math.round(Math.max(0, OUTPUT_WIDTH - width) * pan),
      padY: Math.round(Math.max(0, OUTPUT_HEIGHT - height) / 2),
      canPan: width !== OUTPUT_WIDTH
    };
  }

  // The edges between a caption's words. Speech timings (wordStarts) are used while the line still has
  // as many words and they still fit inside it; otherwise the words share the time evenly.
  // from/to is the part of the caption that is on screen.
  function wordBounds({ start, end, wordStarts }, count, from = start, to = end) {
    const timed = Array.isArray(wordStarts) && wordStarts.length === count &&
      wordStarts.every((time, index) => Number.isFinite(time) && time < end && (index === 0 || (time > start && time > wordStarts[index - 1])));
    if (!timed) return Array.from({ length: count + 1 }, (_unused, index) => from + (to - from) * index / count);
    return [from, ...wordStarts.slice(1).map(time => Math.min(to, Math.max(from, time))), to];
  }

  const api = { OUTPUT_WIDTH, OUTPUT_HEIGHT, LAYOUTS, FONTS, RIGHT_TO_LEFT, fontFor, frame, wordBounds };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else target.clipGeometry = api;
})(typeof window !== 'undefined' ? window : this);
