const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findSpeechMoments } = require('../utils/clip-engine/speech-finding');

function transcriptLines(duration) {
  return Array.from({ length: Math.floor(duration) }, (_unused, second) => ({
    start: second,
    end: second + 1,
    text: `spoken words at ${second}`
  }));
}

test('speech finder transcribes five-minute chunks, shifts chunk-relative timestamps and reuses the saved transcript', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-finding-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const transcriptPath = path.join(folder, 'speech-transcript.json');
  const calls = [];
  const transcribe = async options => {
    calls.push(options);
    return [{ start: 0.5, end: 1.5, text: `chunk ${options.start}` }];
  };
  const aiTextService = { isAvailable: () => true, generateText: async () => '[]' };
  const input = {
    sourcePath: path.join(folder, 'source.mp4'),
    sourceDuration: 601,
    transcriptPath,
    transcribe,
    aiTextService
  };

  await findSpeechMoments(input);
  assert.deepEqual(calls.map(call => [call.start, call.duration, call.language]), [
    [0, 300, 'auto'],
    [300, 300, 'auto'],
    [600, 1, 'auto']
  ]);
  const saved = JSON.parse(fs.readFileSync(transcriptPath, 'utf8'));
  assert.deepEqual(saved.captions.map(caption => [caption.start, caption.end]), [
    [0.5, 1.5],
    [300.5, 301.5],
    [600.5, 601]
  ]);

  await findSpeechMoments({ ...input, transcribe: async () => assert.fail('cached transcript should skip Whisper') });
  assert.equal(calls.length, 3);
});

test('speech finder reports invalid AI JSON', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-finding-json-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));

  await assert.rejects(findSpeechMoments({
    sourcePath: 'source.mp4',
    sourceDuration: 30,
    transcriptPath: path.join(folder, 'speech-transcript.json'),
    transcribe: async () => transcriptLines(30),
    aiTextService: { isAvailable: () => true, generateText: async () => 'not JSON' }
  }), /invalid JSON/);
});

test('speech suggestions snap to transcript edges and keep the highest-scored non-overlapping moments', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-finding-overlap-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const responses = [
    [
      { start: 75.2, end: 89.8, score: 95, reason: 'A complete point.' },
      { start: 10, end: 25, score: 80, reason: 'A useful explanation.' }
    ],
    [
      { start: 77, end: 92, score: 90, reason: 'A repeated overlapping moment.' },
      { start: 110, end: 125, score: 70, reason: 'A separate point.' }
    ]
  ];
  let call = 0;
  const prompts = [];
  const suggestions = await findSpeechMoments({
    sourcePath: 'source.mp4',
    sourceDuration: 140,
    transcriptPath: path.join(folder, 'speech-transcript.json'),
    clipSeconds: 15,
    transcribe: async () => transcriptLines(140),
    aiTextService: {
      isAvailable: () => true,
      generateText: async prompt => {
        prompts.push(prompt);
        return JSON.stringify(responses[call++]);
      }
    }
  });

  assert.ok(prompts.every(prompt => prompt.includes('spoken words at')));
  assert.ok(prompts.every(prompt => !prompt.includes('source.mp4')));
  assert.deepEqual(suggestions.map(({ start, duration, score }) => [start, duration, score]), [
    [75, 15, 95],
    [10, 15, 80],
    [110, 15, 70]
  ]);
});
