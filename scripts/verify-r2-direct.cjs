// node --test scripts/verify-r2-direct.cjs. Only local SDK signing; never print URLs.
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { GetObjectCommand, HeadObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const config = require('../lib/db/system-config-image-storage');
const { createR2Signer } = require('../lib/r2-direct');

const account = 'c'.repeat(32);
const endpoint = 'https://' + account + '.r2.cloudflarestorage.com';
const generation = randomUUID();
const epoch = Date.UTC(2026, 11, 28, 5, 10, 0);
const pointer = (key, bucket = 'private') => '/cache/s3?' + new URLSearchParams({ key, bucket });
const key = 'results/' + generation + '.png';
const original = pointer(key);

function fixture(t, overrides = {}) {
  const bucket = { id: 'private', enabled: true, provider: 's3-compatible', preset: 'r2',
    baseUrl: endpoint + '/', bucketName: 'media', pathPrefix: '/results/', region: 'auto',
    apiKey: randomUUID(), secretKey: randomUUID(), ...overrides };
  const state = { now: epoch + 19_000, buckets: [bucket], reads: 0, network: 0 };
  Object.assign(process.env, { R2_EDGE_ACCOUNT_ID: account, R2_EDGE_BUCKET: 'media', R2_EDGE_SECRET: randomUUID() });
  t.mock.method(Date, 'now', () => state.now);
  t.mock.method(config, 'getImageStorageConfig', async () => {
    state.reads++;
    return { defaultBucketId: 'local', buckets: state.buckets };
  });
  const reject = () => { state.network++; throw new Error('Unexpected network operation'); };
  t.mock.method(globalThis, 'fetch', reject);
  t.mock.method(S3Client.prototype, 'send', reject);
  t.after(() => assert.equal(state.network, 0));
  return { state, bucket };
}

// Compare to the canonical command-based AWS implementation without placing
// either sensitive URL in an assertion diff, trace or test report.
async function compareSdk(t, bucket, signed, objectKey, disposition) {
  assert.ok(signed, 'Missing direct media link');
  const client = new S3Client({
    endpoint, region: 'auto', forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: bucket.apiKey, secretAccessKey: bucket.secretKey },
  });
  t.after(() => client.destroy());
  const input = { Bucket: 'media', Key: objectKey, ResponseContentDisposition: disposition };
  const options = { signingDate: new Date(epoch), expiresIn: 900 };
  const expected = await getSignedUrl(client, new GetObjectCommand(input), options);
  assert.ok(signed === expected, 'Link must match SDK GetObject including URL encoding');
  assert.ok(signed !== await getSignedUrl(client, new HeadObjectCommand(input), options), 'GET must differ from HEAD');
  const url = new URL(signed);
  assert.ok(url.origin === endpoint);
  assert.ok(decodeURIComponent(url.pathname) === '/media/' + objectKey);
  assert.ok(!url.username && !url.password && !url.hash);
  assert.ok(!signed.includes(bucket.secretKey) && !signed.includes(process.env.R2_EDGE_SECRET));
  assert.ok(url.searchParams.get('X-Amz-Credential').endsWith('/auto/s3/aws4_request'));
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.equal(url.searchParams.get('X-Amz-Date'), '20261228T051000Z');
  assert.equal(url.searchParams.get('X-Amz-Expires'), '900');
  assert.ok(url.searchParams.get('response-content-disposition') === (disposition || null));
  const ranged = new Request(signed, { method: 'GET', headers: { Range: 'bytes=0-127' } });
  assert.ok(ranged.url === signed);
  assert.equal(ranged.headers.get('range'), 'bytes=0-127');
}

test('one configuration read signs GET, preview and safe attachment at the same expiration', async t => {
  const { state, bucket } = fixture(t, { region: undefined, forcePathStyle: false });
  const signer = await createR2Signer();
  assert.ok(signer);
  const [source, preview, download] = await Promise.all(['original', 'preview', 'download']
    .map(variant => signer.sign(original, generation, variant)));
  await compareSdk(t, bucket, source, key);
  await compareSdk(t, bucket, preview, key + '.preview.jpg');
  await compareSdk(t, bucket, download, key, 'attachment; filename="sanhub-' + generation + '.png"');
  assert.equal(state.reads, 1);
  assert.equal(signer.expiresAt, epoch + 900_000);
  state.now = epoch + 59_999;
  const sameMinute = await createR2Signer();
  assert.ok(source === await sameMinute.sign(original, generation, 'original'));
  state.now++;
  const later = await createR2Signer();
  assert.ok(source !== await later.sign(original, generation, 'original'));
  assert.equal(later.expiresAt, signer.expiresAt + 60_000);
  state.now = signer.expiresAt;
  assert.ok(await signer.sign(original, generation, 'original') === null);
});

test('S3 encoding matches official SDK for Unicode, literal percent, plus, space, punctuation and video ranges', async t => {
  const prefix = 'private/\u7a7a\u95f4 + 100%';
  const { bucket } = fixture(t, { pathPrefix: prefix });
  const signer = await createR2Signer();
  const object = prefix + '/' + generation + '-\u89c6\u9891 + %20 (1)!*\'".MP4';
  await compareSdk(t, bucket, await signer.sign(pointer(object), generation, 'original'), object);
  await compareSdk(t, bucket, await signer.sign(pointer(object), generation, 'download'), object,
    'attachment; filename="sanhub-' + generation + '.mp4"');
});

test('references require their exact canonical ID and have no derivative route', async t => {
  const { bucket } = fixture(t, { pathPrefix: '' });
  const signer = await createR2Signer();
  for (const index of [0, 19, 20, 49]) {
    const reference = generation + '-ref-' + index;
    const object = reference + '.webp';
    const value = pointer(object);
    await compareSdk(t, bucket, await signer.sign(value, reference, 'original'), object);
    for (const variant of ['preview', 'original', 'download']) {
      assert.ok(await signer.sign(value, generation, variant) === null);
    }
    assert.ok(await signer.sign(value, reference, 'preview') === null);
    assert.ok(await signer.sign(value, reference + '1', 'original') === null);
  }
  for (const suffix of ['-ref-50', '-ref-00', '-ref--1', '-ref-0-ref-1', '-ref-0-x']) {
    const id = generation + suffix;
    assert.ok(await signer.sign(pointer(id + '.png'), id, 'original') === null);
  }
  const reference = generation + '-ref-0';
  assert.ok(await signer.sign(pointer(reference + '.mp4'), reference, 'original') === null);
  assert.ok(await signer.sign(pointer(reference + '-other.png'), reference, 'original') === null);
});

test('invalid edge setup, missing credentials and foreign endpoints disable direct access', async t => {
  const { state, bucket } = fixture(t);
  const secret = process.env.R2_EDGE_SECRET;
  process.env.R2_EDGE_SECRET = '';
  assert.ok(await createR2Signer() === null);
  assert.equal(state.reads, 0);
  process.env.R2_EDGE_SECRET = secret;
  for (const mutation of [
    { enabled: false }, { provider: 'picui' }, { bucketName: 'wrong' }, { apiKey: '' }, { secretKey: undefined },
    { baseUrl: endpoint.replace('https:', 'http:') }, { baseUrl: endpoint + '.invalid' },
    { baseUrl: endpoint + '/prefix' }, { baseUrl: endpoint + '@attacker.invalid' },
    { baseUrl: endpoint.replace(account, 'd'.repeat(32)) },
  ]) {
    state.buckets = [{ ...bucket, ...mutation }];
    assert.ok(await createR2Signer() === null);
  }
  state.buckets = [bucket, { ...bucket, pathPrefix: 'other' }];
  assert.ok(await createR2Signer() === null);
});

test('only an exact owner-bound key, bucket and prefix can be signed', async t => {
  const { state, bucket } = fixture(t);
  state.buckets.push({ ...bucket, id: 'foreign', baseUrl: 'https://foreign.invalid' });
  const signer = await createR2Signer();
  const inputs = [
    original + '&key=another', original + '&bucket=private', original + '#fragment', original + '&extra=true',
    'https://untrusted.invalid' + original, '//untrusted.invalid' + original, 'file:' + key, 'db:0',
    pointer(key, 'foreign'), pointer(key, 'missing'), pointer(key + '.preview.jpg'), pointer(key + '.PREVIEW.JPG'),
    pointer(key + '.mp4'),
    pointer('results/' + randomUUID() + '.jpg'), pointer('results/' + generation + 'extra.png'),
    pointer('results/' + generation + '-ref-0-suffix.png'), pointer('results/' + generation + '-bad\r\nx.png'),
    pointer('results/' + generation + '-bad%0D%0Aheader.jpg'), pointer('results/' + generation + '-bad%2Fpath.jpg'),
    pointer('results/' + generation + '.svg'), pointer('results/' + generation + '-bad' + 'x'.repeat(1024) + '.png'),
    pointer('x' + key), pointer('results2/' + generation + '.png'), pointer('results/../' + key),
    pointer('results/other/' + generation + '.png'), pointer('results//' + generation + '.png'), pointer('/' + key),
    pointer('results\\' + generation + '.png'), pointer('results/%2e%2e/' + key), undefined, null,
  ];
  for (const value of inputs) {
    assert.ok(await signer.sign(value, generation, 'original') === null);
    assert.ok(await signer.sign(value, generation, 'download') === null);
  }
  for (const id of ['', '../', 'a\r\nb', 'a"b', 'x'.repeat(129), undefined, null]) {
    assert.ok(await signer.sign(pointer('results/' + id + '.png'), id, 'download') === null);
  }
  assert.ok(await signer.sign(original, generation, 'write') === null);
  assert.equal(state.reads, 1);
});
