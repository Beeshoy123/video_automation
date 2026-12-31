const fs = require('fs/promises');
const { transcribe } = require('../utils/clip-engine/transcription');

// Letters only, with the common Arabic spelling variants folded together.
const words = text => String(text).replace(/[\u064B-\u065F]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// The share of the spoken words that appear in the transcript.
function heard(reference, transcript) {
  const found = new Set(words(transcript));
  const expected = words(reference);
  return expected.length ? expected.filter(word => found.has(word)).length / expected.length : 0;
}

const MIN_HEARD = 0.6;

const samples = [
  {
    name: 'English',
    file: process.argv[2],
    reference: async () => 'And so my fellow Americans, ask not what your country can do for you, ask what you can do for your country.'
  },
  {
    name: 'Arabic',
    file: process.argv[3],
    reference: () => fs.readFile(process.argv[4], 'utf8')
  }
];

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

async function main() {
  if (samples.some(sample => !sample.file) || !process.argv[4]) throw new Error('Provide the English WAV, the Arabic WAV and the Arabic text file.');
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
        language: 'auto' // the app's default
      });
      transcript = captions.map(caption => caption.text).join(' ').replace(/\s+/g, ' ').trim();
      if (!transcript) error = 'Whisper.cpp returned no speech.';
      else {
        const share = heard(await sample.reference(), transcript);
        console.log(`${sample.name} words heard: ${Math.round(share * 100)}%`);
        if (share < MIN_HEARD) error = `Only ${Math.round(share * 100)}% of the spoken words were in the transcript.`;
      }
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
    'Audio: human recordings. English from whisper.cpp samples; Arabic (Egyptian speaker, Modern Standard Arabic) from Google FLEURS, CC BY 4.0.',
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
