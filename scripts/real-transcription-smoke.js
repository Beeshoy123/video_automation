const fs = require('fs/promises');
const { transcribe } = require('../utils/clip-engine/transcription');

const samples = [
  {
    name: 'English',
    file: process.argv[2],
    language: 'auto',
    matches: text => /\bhello\b/i.test(text) && /\b(english|speech|transcription|test)\b/i.test(text)
  },
  {
    name: 'Arabic',
    file: process.argv[3],
    language: 'auto',
    matches: text => /مرحبا/u.test(text) && /اختبار/u.test(text)
  }
];

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

async function main() {
  if (samples.some(sample => !sample.file)) throw new Error('Provide English and Arabic WAV sample paths.');
  const results = [];
  for (const sample of samples) {
    let transcript = '';
    let error = null;
    try {
      const captions = await transcribe({
        sourcePath: sample.file,
        start: 0,
        duration: 30,
        ffmpegPath: 'ffmpeg',
        modelPath: process.env.WHISPER_MODEL_PATH,
        command: [process.env.WHISPER_CPP_PATH || 'whisper-cli'],
        language: sample.language
      });
      transcript = captions.map(caption => caption.text).join(' ').replace(/\s+/g, ' ').trim();
      if (!transcript) error = 'Whisper.cpp returned no speech.';
      else if (!sample.matches(transcript)) error = 'The transcript did not contain the expected sample words.';
    } catch (caught) {
      error = caught.message;
    }
    results.push({ ...sample, transcript, error });
    console.log(`${sample.name} transcript: ${transcript || '(empty)'}`);
    if (error) console.error(`${sample.name} transcription failed: ${error}`);
  }

  const summary = [
    '# Real local transcription check',
    '',
    'Audio source: computer-generated speech created by eSpeak NG (not human-recorded).',
    '',
    ...results.flatMap(result => [
      `## ${result.name} sample — ${result.error ? 'failed' : 'passed'}`,
      '',
      '<pre>',
      escapeHtml(result.transcript || '(no transcript)'),
      '</pre>',
      ...(result.error ? [`Error: ${escapeHtml(result.error)}`] : []),
      ''
    ])
  ].join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) {
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  } else {
    console.log(summary);
  }
  if (results.some(result => result.error)) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
