// Local speech-to-text through whisper.cpp; no network or paid API is used.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { runFFmpeg, getFFmpegPath } = require('../ffmpeg');

const execFileAsync = promisify(execFile);
const WHISPER_TIMEOUT_MS = 10 * 60 * 1000;

function parseTimestamp(value) {
  const match = /^(?:(\d+):)?(\d{2}):(\d{2})(?:[,.](\d+))?$/.exec(String(value || ''));
  if (!match) return NaN;
  const fraction = match[4] ? Number(`0.${match[4]}`) : 0;
  return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + fraction;
}

function segmentTime(segment, edge) {
  const offset = segment.offsets?.[edge];
  if (Number.isFinite(offset)) return offset / 1000;
  const seconds = segment[edge === 'from' ? 'start' : 'end'];
  if (Number.isFinite(seconds)) return seconds;
  return parseTimestamp(segment.timestamps?.[edge]);
}

// Whisper.cpp lists tokens (pieces of words). A token that begins with a space starts a new word.
function tokenStarts(tokens) {
  const starts = [];
  let newWord = true;
  for (const token of Array.isArray(tokens) ? tokens : []) {
    const text = String(token?.text || '');
    if (text.startsWith('[_')) continue; // markers such as [_BEG_], not speech
    if (/^\s/.test(text)) newWord = true;
    if (!text.trim()) continue;
    if (newWord) starts.push(Number.isFinite(token.offsets?.from) ? token.offsets.from / 1000 : NaN);
    newWord = false;
  }
  return starts;
}

// Quiet stretches reported by FFmpeg's silencedetect, in clip seconds.
function parseSilences(log) {
  const silences = [];
  let from = null;
  for (const [, edge, value] of String(log || '').matchAll(/silence_(start|end):\s*(-?[\d.]+)/g)) {
    if (edge === 'start') from = Math.max(0, Number(value));
    else if (from !== null) silences.push([from, Number(value)]);
  }
  return silences;
}

// Whisper often counts a pause as part of the sentence after it. Returns where speech really starts.
function speechStart(start, end, silences) {
  const pause = silences.find(([from, to]) => from <= start + 0.3 && to > start + 0.3 && to < end);
  return pause ? pause[1] : start;
}

// Start time of every word, in source seconds, or null when the tokens don't match the words.
function segmentWordStarts(segment, words, clipStart, clipDuration, start, end, retime) {
  const starts = tokenStarts(segment.tokens);
  if (starts.length !== words.length || !starts.every(Number.isFinite)) return null;
  let previous = start - 0.02;
  const result = starts.map(time => {
    // Short words can share a time; keep each one a moment after the last.
    previous = Math.max(previous + 0.02, clipStart + Math.min(clipDuration, Math.max(0, retime(time))));
    return Number(previous.toFixed(3));
  });
  return previous < end ? result : null;
}

function splitCaptionLines(words, start, end, wordStarts) {
  const lineCount = Math.ceil(words.length / 6);
  return Array.from({ length: lineCount }, (_unused, index) => {
    const firstWord = index * 6;
    const lastWord = Math.min(firstWord + 6, words.length);
    const line = words.slice(firstWord, lastWord).join(' ');
    if (wordStarts) {
      return {
        start: wordStarts[firstWord],
        end: lastWord < words.length ? wordStarts[lastWord] : Number(end.toFixed(3)),
        text: line,
        wordStarts: wordStarts.slice(firstWord, lastWord)
      };
    }
    return {
      start: Number((start + (end - start) * firstWord / words.length).toFixed(3)),
      end: Number((start + (end - start) * lastWord / words.length).toFixed(3)),
      text: line
    };
  });
}

function parseWhisperOutput(input, clipStart, clipDuration, silences = []) {
  let output;
  try {
    output = typeof input === 'string' ? JSON.parse(input) : input;
  } catch (_error) {
    throw new Error('Whisper.cpp returned invalid JSON transcription output.');
  }
  const segments = output?.transcription ?? output?.segments;
  if (!Array.isArray(segments)) throw new Error('Whisper.cpp returned no timestamped transcription segments.');
  return segments.map(segment => {
    const start = segmentTime(segment, 'from');
    const end = segmentTime(segment, 'to');
    const text = String(segment.text || '').trim();
    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    const relativeStart = Math.min(clipDuration, Math.max(0, start));
    const relativeEnd = Math.min(clipDuration, Math.max(relativeStart, end));
    if (relativeEnd <= relativeStart) return null;
    const words = text.split(/\s+/);
    // Squeeze the word times into the part after the pause.
    const spoken = speechStart(relativeStart, relativeEnd, silences);
    const squeeze = (relativeEnd - spoken) / (relativeEnd - relativeStart);
    const retime = time => spoken + (time - relativeStart) * squeeze;
    const lineStart = clipStart + spoken;
    const lineEnd = clipStart + relativeEnd;
    return splitCaptionLines(words, lineStart, lineEnd, segmentWordStarts(segment, words, clipStart, clipDuration, lineStart, lineEnd, retime));
  }).filter(Boolean).flat();
}

async function transcribe({
  sourcePath,
  start,
  duration,
  ffmpegPath = getFFmpegPath(),
  modelPath = process.env.WHISPER_MODEL_PATH,
  command,
  language = 'auto',
  run = runFFmpeg
}) {
  if (!['auto', 'en', 'ar'].includes(language)) throw Object.assign(new Error('Choose automatic, English or Arabic transcription.'), { status: 400 });
  if (!modelPath || !fs.existsSync(modelPath)) {
    throw Object.assign(new Error('Install a multilingual whisper.cpp model, then set WHISPER_MODEL_PATH to its file.'), { status: 503 });
  }
  const [program, ...leadingArgs] = command || [process.env.WHISPER_CPP_PATH || 'whisper-cli'];
  const workingDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'clip-room-transcription-'));
  const audioPath = path.join(workingDir, 'clip.wav');
  const outputBase = path.join(workingDir, 'transcription');
  try {
    await run([
      '-y', '-v', 'error', '-ss', String(start), '-i', sourcePath, '-t', String(duration),
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', audioPath
    ], { ffmpegPath });
    let silences = [];
    try {
      const report = await run(['-hide_banner', '-nostats', '-i', audioPath, '-af', 'silencedetect=noise=-35dB:d=0.5', '-f', 'null', '-'], { ffmpegPath });
      silences = parseSilences(report?.stderr);
    } catch (_error) {
      // Without the pause list the captions keep Whisper's own timings.
    }
    const args = [...leadingArgs, '-m', modelPath, '-f', audioPath, '-ojf', '-of', outputBase, '-l', language];
    try {
      await execFileAsync(program, args, { timeout: WHISPER_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw Object.assign(new Error('whisper-cli was not found. Install whisper.cpp or set WHISPER_CPP_PATH to its executable.'), { status: 503 });
      }
      if (error.killed) throw new Error('Local transcription took too long and was stopped.');
      throw new Error(`Whisper.cpp transcription failed: ${String(error.stderr || error.message).trim()}`);
    }
    let json;
    try {
      json = await fs.promises.readFile(`${outputBase}.json`, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Whisper.cpp did not create its JSON transcription output.');
      throw error;
    }
    return parseWhisperOutput(json, start, duration, silences);
  } finally {
    await fs.promises.rm(workingDir, { recursive: true, force: true });
  }
}

module.exports = { transcribe, parseWhisperOutput, parseSilences };
