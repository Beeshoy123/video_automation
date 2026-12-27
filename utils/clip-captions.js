// ENGINE: FFmpeg & Cut · used by: Clip to Shorts
// Builds the ASS subtitle file for a quick clip: captions, top banner and channel tag.

const { FONTS, RIGHT_TO_LEFT, fontFor } = require('../dashboard/clip-geometry');

const FONT = FONTS.latin.name;
// libass sizes a font by its line box; this turns an on-screen pixel size into an ASS size.
const FONT_BOX = FONTS.latin.box;
// Arabic gets its own bundled font, so it is the same size on every computer and in the preview.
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

// Braces and backslashes are ASS commands, so typed text cannot contain them.
const assText = value => String(value || '').replaceAll('{', '(').replaceAll('}', ')').replaceAll('\\', '/').replace(/\s+/g, ' ').trim();

// ASS colours are &HAABBGGRR.
const STYLE_LOOK = {
  pop: { outlineColour: '&H00000000', borderStyle: 1, outline: 8 },
  outline: { outlineColour: '&H19000000', borderStyle: 1, outline: 5 },
  pill: { outlineColour: '&H24120C0A', borderStyle: 3, outline: 16 },
  neon: { outlineColour: '&H005C3BFF', borderStyle: 1, outline: 6 }
};

function styleLine(name, { size, outlineColour, borderStyle, outline, alignment, marginV = 0, colour = '&H00FFFFFF' }) {
  return `Style: ${name},${FONT},${Math.round(size * FONT_BOX)},${colour},${colour},${outlineColour},&H00000000,-1,0,0,0,100,100,0,0,${borderStyle},${outline},0,${alignment},76,76,${marginV},1`;
}

// captions use source-video seconds; they are moved to clip time and cut to the clip.
function captionsForClip(captions, startSeconds, duration) {
  return captions
    .map(caption => ({
      start: Math.max(0, caption.start - startSeconds),
      end: Math.min(duration, caption.end - startSeconds),
      text: assText(caption.text).toUpperCase()
    }))
    .filter(caption => caption.text && caption.end - caption.start > 0.05)
    .sort((a, b) => a.start - b.start);
}

function buildAss({ captions = [], startSeconds = 0, duration, captionStyle = 'pop', captionSize = 68, captionY = 74, banner = '', watermark = '' }) {
  const look = STYLE_LOOK[captionStyle] || STYLE_LOOK.pop;
  const events = [];
  const add = (start, end, style, text) => events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`);
  const position = `{\\an5\\pos(540,${Math.round(1920 * captionY / 100)})${captionStyle === 'neon' ? '\\blur8' : ''}}`;

  for (const caption of captionsForClip(captions, startSeconds, duration)) {
    const words = caption.text.split(' ');
    // Word-by-word highlight breaks right-to-left shaping, so those lines stay whole.
    if (captionStyle !== 'pop' || RIGHT_TO_LEFT.test(caption.text)) {
      add(caption.start, caption.end, 'Caption', position + fontTag(caption.text, captionSize) + caption.text);
      continue;
    }
    const step = (caption.end - caption.start) / words.length;
    words.forEach((_word, active) => {
      const line = words.map((word, index) => (index === active ? `{\\c&H15CCFA&}${word}{\\c&HFFFFFF&}` : word)).join(' ');
      add(caption.start + active * step, caption.start + (active + 1) * step, 'Caption', position + line);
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
    styleLine('Banner', { size: 44, outlineColour: '&H005C3BFF', borderStyle: 3, outline: 20, alignment: 8, marginV: 110 }),
    styleLine('Tag', { size: 32, outlineColour: '&H66000000', borderStyle: 1, outline: 2, alignment: 2, marginV: 70, colour: '&H50FFFFFF' }),
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    ''
  ].join('\n');
}

module.exports = { buildAss, captionsForClip, assTime, CAPTION_STYLES };
