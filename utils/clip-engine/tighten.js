// Proposes cuts that tighten a clip: quiet pauses and filler sounds.
// It only proposes. The user reviews each cut before anything is rendered.
const { isFiller } = require('./framing');
const { parseSilences } = require('./transcription');

const MIN_PAUSE = 0.6; // shorter gaps are the natural rhythm of speech
const BREATH = 0.15; // left on each side of a pause so speech does not sound clipped
const MIN_CUT = 0.3;
const MAX_FILLER = 1.2; // a longer "um" means the word timing is wrong

const round = value => Number(value.toFixed(3));

// Quiet stretches of the clip, from the sound itself, so music and laughter are never treated as a pause.
async function findPauses({ sourcePath, start, duration, run, ffmpegPath }) {
  const { stderr } = await run([
    '-hide_banner', '-nostats', '-ss', String(start), '-t', String(duration), '-i', sourcePath,
    '-vn', '-af', `silencedetect=noise=-35dB:d=${MIN_PAUSE}`, '-f', 'null', '-'
  ], { ffmpegPath });
  return parseSilences(stderr);
}

function pauseCuts(silences, start, duration) {
  return silences.flatMap(([from, to]) => {
    const first = from <= 0.05 ? 0 : from + BREATH;
    const last = to >= duration - 0.05 ? duration : to - BREATH;
    return last - first >= MIN_CUT ? [{ start: round(start + first), end: round(start + last), kind: 'pause', label: 'Pause' }] : [];
  });
}

// Needs word timings, which only auto captions have.
function fillerCuts(captions, start, duration) {
  return captions.flatMap(caption => {
    const words = caption.text.trim().split(/\s+/);
    const times = caption.wordStarts;
    if (times?.length !== words.length) return [];
    return words.flatMap((word, index) => {
      const from = times[index];
      const to = Math.min(index + 1 < words.length ? times[index + 1] : caption.end, from + MAX_FILLER);
      if (!isFiller(word) || !(from >= start && to <= start + duration && to - from >= 0.1)) return [];
      return [{ start: round(from), end: round(to), kind: 'filler', label: word.replace(/[^\p{L}]/gu, '') }];
    });
  });
}

module.exports = { findPauses, pauseCuts, fillerCuts };
