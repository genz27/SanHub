// node --test scripts/verify-r2-preview.cjs. No credentials, network or FFmpeg required.
require('./load-typescript.cjs');
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { setImmediate: tick } = require('node:timers/promises');
const settings = require('../lib/db/system-config-image-storage');
const storage = require('../lib/s3-cache');
const decoder = require('../lib/media-preview');
const { uploadToImageBucket, uploadBufferToImageBucket, uploadStreamToImageBucket } = require('../lib/picui');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'r2-preview-check-'));
process.env.TMPDIR = process.env.TEMP = process.env.TMP = scratch;
after(() => fs.rmdirSync(scratch));
const account = 'b'.repeat(32);
const bucket = {
  id: 'test', enabled: true, provider: 's3-compatible', preset: 'r2', pathPrefix: '/private/',
  baseUrl: 'https://' + account + '.r2.cloudflarestorage.com/', bucketName: 'media',
  apiKey: randomUUID(), secretKey: randomUUID(), region: 'auto',
};
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
const original = Buffer.from('unchanged original');
const stream = () => Readable.from([original]);
const pointer = name => '/cache/s3?key=private%2F' + name + '&bucket=test';

function fixture(t, decode = async () => jpeg, fail = () => false) {
  process.env.R2_EDGE_ACCOUNT_ID = account;
  process.env.R2_EDGE_BUCKET = bucket.bucketName;
  process.env.R2_EDGE_SECRET = randomUUID();
  const config = { defaultBucketId: bucket.id, buckets: [{ ...bucket }] };
  const calls = [];
  t.mock.method(settings, 'getImageStorageConfig', async () => config);
  const extract = t.mock.method(decoder, 'extractFrame', decode);
  t.mock.method(storage, 'getS3Client', async () => ({
    async send({ input }, { abortSignal }) {
      const { Body, Key, ContentType, ContentLength, CacheControl, Bucket } = input;
      const streaming = !Buffer.isBuffer(Body);
      const call = { Key, ContentType, ContentLength, CacheControl, Bucket, streaming, abortSignal };
      calls.push(call);
      if (fail(Key)) throw new Error('simulated upload failure');
      const hash = createHash('sha256');
      let bytes = 0;
      for await (const chunk of streaming ? Body : [Body]) {
        bytes += chunk.length;
        hash.update(chunk);
      }
      call.bytes = bytes;
      call.hash = hash.digest('hex');
    },
  }));
  return { config, calls, extract };
}

test('only the bound R2 bucket gets previews, excluding reference inputs and non-media', async t => {
  const { config, calls, extract } = fixture(t);
  await uploadBufferToImageBucket(original, 'image/jpeg', 'job-ref-2.jpg');
  await uploadStreamToImageBucket(stream(), original.length, 'image/png', 'job-ref-10-name.png');
  await uploadBufferToImageBucket(original, 'text/plain', 'notes.txt');
  process.env.R2_EDGE_SECRET = '';
  await uploadBufferToImageBucket(original, 'image/png', 'disabled.png');
  process.env.R2_EDGE_SECRET = randomUUID();
  config.buckets[0].bucketName = 'another-bucket';
  await uploadBufferToImageBucket(original, 'image/png', 'different.png');
  config.buckets[0] = { ...bucket, preset: 'aws', baseUrl: 'https://s3.amazonaws.com' };
  await uploadStreamToImageBucket(stream(), original.length, 'video/mp4', 'aws.mp4');
  config.defaultBucketId = 'local';
  assert.equal(await uploadBufferToImageBucket(original, 'image/png', 'local.png'), null);
  assert.equal(extract.mock.callCount(), 0);
  assert.equal(calls.length, 6);
  assert.ok(calls.every(call => !call.Key.endsWith('.preview.jpg')));
  assert.deepEqual(fs.readdirSync(scratch), []);
});

test('buffered images retain their private pointer and bytes, then publish a separate JPEG', async t => {
  const { calls, extract } = fixture(t);
  const url = await uploadToImageBucket('data:image/png;base64,' + original.toString('base64'), 'result.png');
  assert.equal(url, pointer('result.png'));
  assert.deepEqual(extract.mock.calls[0].arguments[0], original);
  assert.deepEqual(calls.map(call => call.Key), ['private/result.png', 'private/result.png.preview.jpg']);
  assert.deepEqual(calls.map(call => call.ContentType), ['image/png', 'image/jpeg']);
  assert.deepEqual(calls.map(call => call.hash), [original, jpeg].map(data => createHash('sha256').update(data).digest('hex')));
  assert.ok(calls.every(call => call.Bucket === 'media' && call.CacheControl === 'private, no-cache' &&
    call.bytes === call.ContentLength && !call.streaming));
  assert.ok(calls[1].abortSignal instanceof AbortSignal);
  assert.deepEqual(fs.readdirSync(scratch), []);
});

test('large stream reaches the bucket incrementally and the decoder can seek to its tail', async t => {
  const part = Buffer.alloc(1024 * 1024, 7);
  const tail = Buffer.from('moov');
  const length = 25 * part.length + tail.length;
  const digest = createHash('sha256');
  let observed;
  const { calls } = fixture(t, async file => {
    const fd = fs.openSync(file, 'r');
    try {
      const bytes = Buffer.alloc(tail.length);
      fs.readSync(fd, bytes, 0, bytes.length, length - bytes.length);
      observed = [fs.fstatSync(fd).size, bytes, calls[0].bytes, path.dirname(file)];
      return jpeg;
    } finally {
      fs.closeSync(fd);
    }
  });
  let started = false;
  const source = Readable.from((async function* () {
    for (let i = 0; i < 25; i++) {
      digest.update(part);
      yield part;
    }
    started = calls.length === 1;
    digest.update(tail);
    yield tail;
  })(), { objectMode: false });
  assert.equal(await uploadStreamToImageBucket(source, length, 'video/mp4', 'movie.mp4'), pointer('movie.mp4'));
  assert.equal(started, true);
  assert.equal(calls[0].streaming, true);
  assert.equal(calls[0].hash, digest.digest('hex'));
  assert.deepEqual(observed, [length, tail, length, scratch]);
  assert.deepEqual(calls.map(call => call.Key), ['private/movie.mp4', 'private/movie.mp4.preview.jpg']);
  assert.deepEqual(fs.readdirSync(scratch), []);
});

test('buffered video is also seekable and cleanup runs even when decoding fails', async t => {
  let copy;
  const { calls } = fixture(t, async file => {
    copy = fs.readFileSync(file);
    throw new Error('invalid video');
  });
  assert.equal(await uploadBufferToImageBucket(original, 'video/mp4', 'movie.mp4'), pointer('movie.mp4'));
  assert.deepEqual(copy, original);
  assert.deepEqual(calls.map(call => call.Key), ['private/movie.mp4']);
  assert.deepEqual(fs.readdirSync(scratch), []);
});

test('scratch errors and failed preview uploads do not re-upload or discard a successful original', async t => {
  const { calls } = fixture(t, undefined, key => key.endsWith('.preview.jpg'));
  const fsPromises = require('node:fs/promises');
  const open = t.mock.method(fsPromises, 'open', async () => { throw new Error('unavailable'); });
  assert.equal(await uploadStreamToImageBucket(stream(), original.length, 'video/mp4', 'one.mp4'), pointer('one.mp4'));
  open.mock.restore();
  assert.equal(await uploadStreamToImageBucket(stream(), original.length, 'video/mp4', 'two.mp4'), pointer('two.mp4'));
  assert.deepEqual(calls.map(call => call.Key), ['private/one.mp4', 'private/two.mp4', 'private/two.mp4.preview.jpg']);
  assert.deepEqual(fs.readdirSync(scratch), []);
});

test('a full scratch disk skips only the derivative and never truncates the original', async t => {
  const { calls, extract } = fixture(t);
  const promises = require('node:fs/promises');
  const open = promises.open;
  t.mock.method(promises, 'open', async (...args) => {
    const file = await open(...args);
    t.mock.method(file, 'writeFile', async () => { throw new Error('disk full'); });
    return file;
  });
  const name = 'space.mp4';
  assert.equal(await uploadStreamToImageBucket(stream(), original.length, 'video/mp4', name), pointer(name));
  assert.equal(extract.mock.callCount(), 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].hash, createHash('sha256').update(original).digest('hex'));
  assert.deepEqual(fs.readdirSync(scratch), []);
});

test('failed original, failed producer and wrong stream lengths never publish a preview', async t => {
  const { calls, extract } = fixture(t, undefined, key => key.endsWith('fail.mp4'));
  for (const delta of [-1, 1]) {
    await assert.rejects(uploadStreamToImageBucket(stream(), original.length + delta, 'video/mp4', 'size.mp4'));
  }
  await assert.rejects(uploadStreamToImageBucket(stream(), original.length, 'video/mp4', 'fail.mp4'));
  const source = Readable.from((async function* () {
    yield original;
    throw new Error('bad producer');
  })());
  await assert.rejects(uploadStreamToImageBucket(source, original.length + 1, 'video/mp4', 'bad.mp4'));
  assert.equal(extract.mock.callCount(), 0);
  assert.ok(calls.every(call => !call.Key.endsWith('.preview.jpg')));
  assert.deepEqual(fs.readdirSync(scratch), []);
});

test('normal bursts wait within a bounded preview queue and retain every result', async t => {
  let active = 0, peak = 0;
  const { calls } = fixture(t, async () => {
    active++;
    peak = Math.max(peak, active);
    await tick();
    active--;
    return jpeg;
  });
  const jobs = Array.from({ length: 10 }, (_, i) => uploadBufferToImageBucket(original, 'image/png', i + '.png'));
  const urls = await Promise.all(jobs);
  assert.equal(new Set(urls).size, jobs.length);
  assert.equal(peak, 4);
  assert.equal(calls.filter(call => call.Key.endsWith('.preview.jpg')).length, jobs.length);
});

test('source failure while queued cancels the wait without opening a file or uploading', { timeout: 5000 }, async t => {
  let unblock;
  const paused = new Promise(resolve => { unblock = resolve; });
  const { calls, extract } = fixture(t, async () => { await paused; return jpeg; });
  const running = Array.from({ length: 4 }, (_, i) => uploadBufferToImageBucket(original, 'image/png', i + '.png'));
  try {
    await tick();
    assert.equal(extract.mock.callCount(), 4);
    const source = new Readable({ read() {} });
    const upload = uploadStreamToImageBucket(source, 4096, 'video/mp4', 'cancelled.mp4');
    await tick();
    source.destroy(new Error('source disconnected'));
    await assert.rejects(upload, /Failed to upload media stream/);
    assert.equal(calls.length, 4);
    assert.deepEqual(fs.readdirSync(scratch), []);
  } finally {
    unblock();
    await Promise.all(running);
  }
});
