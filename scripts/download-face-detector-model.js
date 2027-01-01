const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
const MODEL_PATH = path.join(__dirname, '..', 'dashboard', 'models', 'face_detector.tflite');
const MAX_BYTES = 20 * 1024 * 1024;

function download(url, destination, redirects = 0) {
  if (redirects > 3) return Promise.reject(new Error('The model download redirected too many times.'));
  return new Promise((resolve, reject) => {
    const request = https.get(url, response => {
      if ([301, 302, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        return download(new URL(response.headers.location, url), destination, redirects + 1).then(resolve, reject);
      }
      if (response.statusCode !== 200) {
        response.resume();
        return reject(new Error(`Face detector model download failed with HTTP ${response.statusCode}.`));
      }

      let bytes = 0;
      const limit = new Transform({
        transform(chunk, _encoding, callback) {
          bytes += chunk.length;
          callback(bytes <= MAX_BYTES ? null : new Error('The face detector model exceeded its size limit.'), chunk);
        }
      });
      pipeline(response, limit, fs.createWriteStream(destination))
        .then(() => bytes ? resolve() : reject(new Error('The face detector model download was empty.')))
        .catch(reject);
    });
    request.setTimeout(30000, () => request.destroy(new Error('The face detector model download timed out.')));
    request.on('error', reject);
  });
}

async function main() {
  const folder = path.dirname(MODEL_PATH);
  await fs.promises.mkdir(folder, { recursive: true });
  const temporaryPath = `${MODEL_PATH}.part`;
  try {
    await download(MODEL_URL, temporaryPath);
    await fs.promises.rm(MODEL_PATH, { force: true });
    await fs.promises.rename(temporaryPath, MODEL_PATH);
    process.stdout.write(`Local face detector model installed at ${MODEL_PATH}\n`);
  } catch (error) {
    await fs.promises.rm(temporaryPath, { force: true });
    throw error;
  }
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
