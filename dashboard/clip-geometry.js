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
    if (!Number.isFinite(sourceWidth) || sourceWidth <= 0 ||
      !Number.isFinite(sourceHeight) || sourceHeight <= 0) {
      throw new RangeError('Source dimensions must be finite positive numbers');
    }
    if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(panX)) {
      throw new RangeError('Zoom must be positive and panX must be finite');
    }
    const fill = layout === 'fill';
    const pick = fill ? Math.max : Math.min;
    const scale = pick(OUTPUT_WIDTH / sourceWidth, OUTPUT_HEIGHT / sourceHeight) * zoom;
    let width = even(sourceWidth * scale);
    let height = even(sourceHeight * scale);
    if (!Number.isFinite(width) || !Number.isFinite(height) ||
      width > Number.MAX_SAFE_INTEGER || height > Number.MAX_SAFE_INTEGER) {
      throw new RangeError('Scaled source dimensions exceed the safe range');
    }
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

  // ----- tightening a clip. Cuts are { start, end, kind } in source seconds. -----
  // Deliberately short: words such as "like", "so" or "يعني" often carry meaning.
  const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'hmm', 'mm', 'mmm', 'امم', 'اممم', 'ممم', 'ااا']);
  const isFiller = word => FILLERS.has(String(word).toLowerCase().replace(/[^\p{L}]/gu, '').replace(/[أإآ]/g, 'ا'));
  const MIN_KEEP = 0.15; // anything shorter left between two cuts is cut as well

  // The stretches of the clip to remove: inside the clip, on the 30 fps grid, not overlapping.
  function mergeCuts(cuts, start, duration) {
    const snap = value => Math.round(value * 30) / 30;
    const within = value => Math.min(duration, Math.max(0, snap(value - start)));
    const inside = (cuts || [])
      .map(cut => [within(Number(cut.start)), within(Number(cut.end))])
      .filter(([from, to]) => to > from)
      .sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [from, to] of inside) {
      const last = merged[merged.length - 1];
      if (last && from - last[1] < MIN_KEEP) last[1] = Math.max(last[1], to);
      else merged.push([from < MIN_KEEP ? 0 : from, to]);
    }
    const tail = merged[merged.length - 1];
    if (tail && duration - tail[1] < MIN_KEEP) tail[1] = duration;
    return merged.map(([from, to]) => ({ start: start + from, end: start + to }));
  }

  // Where a source time lands once the merged cuts before it are gone.
  const keptTime = (time, merged) => merged.reduce((result, cut) => result - Math.max(0, Math.min(time, cut.end) - cut.start), time);

  function interpolatePanX(keyframes, time, fallback = 50) {
    if (!Array.isArray(keyframes) || !keyframes.length || !Number.isFinite(time)) return fallback;
    if (time <= keyframes[0].time) return keyframes[0].panX;
    for (let index = 1; index < keyframes.length; index += 1) {
      const previous = keyframes[index - 1];
      const next = keyframes[index];
      if (time <= next.time) {
        const progress = (time - previous.time) / (next.time - previous.time);
        return previous.panX + (next.panX - previous.panX) * progress;
      }
    }
    return keyframes[keyframes.length - 1].panX;
  }

  function remapPanKeyframes(keyframes, clipStart, merged) {
    const mapped = keyframes.map(({ time, panX }) => ({
      time: Math.max(0, keptTime(clipStart + time, merged) - clipStart),
      panX
    }));
    const result = [];
    for (const keyframe of mapped) {
      const previous = result[result.length - 1];
      if (previous && Math.abs(previous.time - keyframe.time) < 0.001) previous.panX = keyframe.panX;
      else result.push(keyframe);
    }
    return result;
  }

  // Takes a cut "um" out of the caption text too.
  function dropCutFillers(captions, cuts) {
    const fillers = (cuts || []).filter(cut => cut.kind === 'filler');
    if (!fillers.length) return captions;
    return captions.map(caption => {
      const words = caption.text.trim().split(/\s+/);
      if (caption.wordStarts?.length !== words.length) return caption;
      const keep = words.map((word, index) => !(isFiller(word) &&
        fillers.some(cut => caption.wordStarts[index] >= cut.start - 0.05 && caption.wordStarts[index] < cut.end)));
      if (keep.every(Boolean)) return caption;
      return { ...caption, text: words.filter((_word, index) => keep[index]).join(' '), wordStarts: caption.wordStarts.filter((_time, index) => keep[index]) };
    }).filter(caption => caption.text);
  }

  // Captions moved onto the shortened timeline.
  function tightenCaptions(captions, cuts, merged) {
    return dropCutFillers(captions, cuts).map(caption => {
      let previous = -Infinity;
      return {
        ...caption,
        start: keptTime(caption.start, merged),
        end: keptTime(caption.end, merged),
        ...(caption.wordStarts && { wordStarts: caption.wordStarts.map(time => (previous = Math.max(previous + 0.02, keptTime(time, merged)))) })
      };
    });
  }

  const api = { OUTPUT_WIDTH, OUTPUT_HEIGHT, LAYOUTS, FONTS, RIGHT_TO_LEFT, fontFor, frame, wordBounds, isFiller, mergeCuts, keptTime, interpolatePanX, remapPanKeyframes, dropCutFillers, tightenCaptions };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else target.clipGeometry = api;
})(typeof window !== 'undefined' ? window : this);
