const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { youtubeUrl, downloadArgs, parseHeatmap, friendlyError } = require('../utils/link-import');
const { QuickClipService } = require('../utils/quick-clip-service');
const { getFFmpegPath } = require('../utils/ffmpeg');

const ffmpeg = fs.existsSync(getFFmpegPath()) ? getFFmpegPath() : 'ffmpeg';
const canonical = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

test('YouTube links are reduced to one video id', () => {
  for (const link of [
    canonical, 'https://youtu.be/dQw4w9WgXcQ?si=abc', 'youtube.com/shorts/dQw4w9WgXcQ',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=9', 'https://www.youtube.com/live/dQw4w9WgXcQ'
  ]) assert.equal(youtubeUrl(link), canonical, link);
});

test('other links and option-like text are refused', () => {
  for (const link of [
    '', 'hello', '--exec=calc', 'file:///etc/passwd', 'https://example.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/playlist?list=PL123',
    'https://www.instagram.com/reel/abc/'
  ]) assert.throws(() => youtubeUrl(link), /YouTube video/, link);
});

test('the link is passed after the end of options', () => {
  const args = downloadArgs(canonical, 'folder', { maxBytes: 100 });
  assert.deepEqual(args.slice(-2), ['--', canonical]);
  assert.ok(args.includes('--no-playlist'));
  assert.ok(args.includes('before_dl:HEATMAP:%(heatmap)j'));
});

test('YouTube heatmaps must contain valid time ranges and values', () => {
  const heatmap = [{ start_time: 12, end_time: 14, value: 0.8 }];
  assert.deepEqual(parseHeatmap(JSON.stringify(heatmap)), heatmap);
  assert.equal(parseHeatmap('NA'), null);
  assert.equal(parseHeatmap('[]'), null);
  assert.equal(parseHeatmap('[{"start_time":12,"end_time":12,"value":0.8}]'), null);
});

test('only real sign-in problems ask for a sign-in', () => {
  for (const reason of [
    'Private video. Sign in if you have been granted access', 'Sign in to confirm your age',
    'This video is age-restricted', 'Join this channel to get access to members-only content'
  ]) assert.match(friendlyError(`ERROR: [youtube] x: ${reason}`), /wants a sign-in/, reason);
  // "page" and "message" contain "age"; they are not age restrictions.
  for (const reason of [
    'Unable to download webpage: HTTP Error 403: Forbidden', 'Unable to download API page: timed out',
    'Video unavailable. See the error message'
  ]) assert.match(friendlyError(`ERROR: [youtube] x: ${reason}`), /download failed/, reason);
});

test('YouTube bot challenges ask you to download and upload the video', () => {
  assert.equal(
    friendlyError('ERROR: [youtube] x: Sign in to confirm you’re not a bot.'),
    "YouTube is blocking this server's download. Download the video yourself and upload the file."
  );
});

// A stand-in downloader, so the tests never touch the network.
function fakeDownloader(dir, body) {
  const script = path.join(dir, 'fake-yt-dlp.js');
  fs.writeFileSync(script, `const fs = require('fs'); const args = process.argv.slice(2);
const out = args[args.indexOf('-o') + 1].replace('%(ext)s', 'mp4');
${body}`);
  return [process.execPath, script];
}

test('a downloaded video is listed like an upload, and a failure leaves nothing behind', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sample = path.join(dir, 'sample.mp4');
  execFileSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=6', '-pix_fmt', 'yuv420p', sample]);

  const good = new QuickClipService(dir, { downloader: fakeDownloader(dir, `console.log('TITLE:My video'); console.log('HEATMAP:[{"start_time":12,"end_time":14,"value":0.8}]'); console.log('PCT:  55.0%'); console.log('PCT:  20.0%');
fs.copyFileSync(${JSON.stringify(sample)}, out);`) });
  const seen = [];
  const source = await good.importLink(canonical, { onProgress: value => seen.push(value) });
  assert.equal(source.name, 'My video');
  assert.equal(source.width, 320);
  assert.deepEqual(source.heatmap, [{ start_time: 12, end_time: 14, value: 0.8 }]);
  assert.deepEqual((await good.getSource(source.id)).heatmap, source.heatmap);
  assert.deepEqual(seen, [55, 55]);
  assert.equal((await good.listSources()).length, 1);

  const missingHeatmap = new QuickClipService(dir, { downloader: fakeDownloader(dir, `console.log('HEATMAP:NA');
fs.copyFileSync(${JSON.stringify(sample)}, out);`) });
  const withoutHeatmap = await missingHeatmap.importLink(canonical);
  assert.equal(withoutHeatmap.heatmap, undefined);
  assert.equal((await missingHeatmap.getSource(withoutHeatmap.id)).heatmap, undefined);

  const bad = new QuickClipService(dir, { downloader: fakeDownloader(dir, "console.error('ERROR: [youtube] x: Private video'); process.exit(1);") });
  await assert.rejects(bad.importLink(canonical), /sign-in/);
  const empty = new QuickClipService(dir, { downloader: fakeDownloader(dir, '') });
  await assert.rejects(empty.importLink(canonical), /Nothing was downloaded/);
  const missing = new QuickClipService(dir, { downloader: [path.join(dir, 'no-such-program')] });
  await assert.rejects(missing.importLink(canonical), /not installed/);
  assert.equal(fs.readdirSync(path.join(dir, 'data', 'clips')).length, 2);
});
