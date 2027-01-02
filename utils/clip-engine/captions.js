const framing = require('./framing');
const { FONTS, RIGHT_TO_LEFT, fontFor, wordBounds } = framing;

const FONT = FONTS.latin.name;
const FONT_BOX = FONTS.latin.box;
const fontTag = (text, size) => {
  const font = fontFor(text);
  return font === FONTS.latin ? '' : `{\\fn${font.name}\\fs${Math.round(size * font.box)}}`;
};
const CAPTION_STYLES = ['pop', 'pill', 'outline', 'neon'];

const assTime = seconds => {
  const total = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(total / 360000);
  const minutes = Math.floor((total % 360000) / 6000);
  const secs = Math.floor((total % 6000) / 100);
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(total % 100).padStart(2, '0')}`;
};

const srtTime = seconds => {
  const milliseconds = Math.max(0, Math.round(Number(seconds || 0) * 1000));
  const hours = Math.floor(milliseconds / 3600000);
  const minutes = Math.floor((milliseconds % 3600000) / 60000);
  const secs = Math.floor((milliseconds % 60000) / 1000);
  const millis = milliseconds % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
};

function captionsToSrt(captions = []) {
  return captions
    .filter(caption => String(caption.text || '').trim() && caption.end > caption.start)
    .map((caption, index) => `${index + 1}\n${srtTime(caption.start)} --> ${srtTime(caption.end)}\n${caption.text}\n`)
    .join('\n');
}

const assText = value => String(value || '').replaceAll('{', '(').replaceAll('}', ')').replaceAll('\\', '/').replace(/\s+/g, ' ').trim();

const STYLE_LOOK = {
  pop: { outlineColour: '&H00000000', borderStyle: 1, outline: 8 },
  outline: { outlineColour: '&H19000000', borderStyle: 1, outline: 5 },
  pill: { outlineColour: '&H24120C0A', borderStyle: 3, outline: 16 },
  neon: { outlineColour: '&H005C3BFF', borderStyle: 1, outline: 6 }
};

function styleLine(name, { size, outlineColour, borderStyle, outline, alignment, marginV = 0, colour = '&H00FFFFFF' }) {
  return `Style: ${name},${FONT},${Math.round(size * FONT_BOX)},${colour},${colour},${outlineColour},&H00000000,-1,0,0,0,100,100,0,0,${borderStyle},${outline},0,${alignment},76,76,${marginV},1`;
}

function captionsForClip(captions, startSeconds, duration) {
  return captions
    .map(caption => ({
      start: Math.max(0, caption.start - startSeconds),
      end: Math.min(duration, caption.end - startSeconds),
      text: assText(caption.text).toUpperCase(),
      y: caption.y !== undefined && caption.y !== null && Number.isFinite(Number(caption.y)) ? Number(caption.y) : null,
      // Kept uncut, so a line trimmed by the clip edge still highlights the word being said.
      spoken: {
        start: caption.start - startSeconds,
        end: caption.end - startSeconds,
        wordStarts: Array.isArray(caption.wordStarts) ? caption.wordStarts.map(time => time - startSeconds) : undefined
      }
    }))
    .filter(caption => caption.text && caption.end - caption.start > 0.05)
    .sort((a, b) => a.start - b.start);
}

function safeCaptionY(value, text, size) {
  const requested = Number(value);
  const safe = framing.safeArea();
  const margin = Math.min(Math.round(size * fontFor(text).box / 2), safe.height / 2);
  const top = safe.top + margin;
  const bottom = safe.bottom - margin;
  const y = Number.isFinite(requested) ? requested : 74;
  return Math.max(top, Math.min(bottom, framing.OUTPUT_HEIGHT * y / 100));
}

function buildAss({ captions = [], startSeconds = 0, duration, captionStyle = 'pop', captionSize = 68, captionY = 74, bannerY = (110 / 1920) * 100, banner = '', watermark = '' }) {
  const look = STYLE_LOOK[captionStyle] || STYLE_LOOK.pop;
  const events = [];
  const add = (start, end, style, text) => events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`);

  for (const caption of captionsForClip(captions, startSeconds, duration)) {
    const position = `{\\an5\\pos(${framing.OUTPUT_WIDTH / 2},${Math.round(safeCaptionY(caption.y ?? captionY, caption.text, captionSize))})${captionStyle === 'neon' ? '\\blur8' : ''}}`;
    const words = caption.text.split(' ');
    if (captionStyle !== 'pop' || RIGHT_TO_LEFT.test(caption.text)) {
      add(caption.start, caption.end, 'Caption', position + fontTag(caption.text, captionSize) + caption.text);
      continue;
    }
    const bounds = wordBounds(caption.spoken, words.length, caption.start, caption.end);
    words.forEach((_word, active) => {
      if (bounds[active + 1] - bounds[active] < 0.005) return; // said outside the clip
      const line = words.map((word, index) => (index === active ? `{\\c&H15CCFA&}${word}{\\c&HFFFFFF&}` : word)).join(' ');
      add(bounds[active], bounds[active + 1], 'Caption', position + line);
    });
  }
  const title = assText(banner).toUpperCase();
  const tag = assText(watermark);
  if (title) add(0, duration, 'Banner', fontTag(title, 44) + title);
  if (tag) add(0, duration, 'Tag', fontTag(tag, 32) + tag);

  return [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1080', 'PlayResY: 1920', 'WrapStyle: 1', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleLine('Caption', { size: captionSize, ...look, alignment: 5 }),
    styleLine('Banner', { size: 44, outlineColour: '&H005C3BFF', borderStyle: 3, outline: 20, alignment: 8, marginV: Math.round(1920 * bannerY / 100) }),
    styleLine('Tag', { size: 32, outlineColour: '&H66000000', borderStyle: 1, outline: 2, alignment: 2, marginV: 70, colour: '&H50FFFFFF' }),
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    ''
  ].join('\n');
}

module.exports = { buildAss, captionsForClip, captionsToSrt, assTime, CAPTION_STYLES };
