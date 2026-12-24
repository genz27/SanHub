// Run with node --test scripts/verify-storage.cjs. No external services required.
require('./load-typescript.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const { test } = require('node:test');

process.env.DB_TYPE = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.ADMIN_EMAIL = 'verify@example.test';
process.env.ADMIN_PASSWORD = randomUUID();
process.env.PICUI_API_KEY = '';

const { getSystemConfig, updateSystemConfig, getPublicSystemConfig, getImageStorageConfig,
  resolveImageStorageConfig } = require('../lib/db/system-config');
const { normalizeImageStorage, settingsForAdmin, StorageSettingsError } = require('../lib/storage-settings');
const { awsEndpoint } = require('../lib/storage-presets');
const { resolveDefaultImageBucket, uploadBufferToImageBucket, uploadToImageBucket,
  uploadStreamToImageBucket } = require('../lib/picui');
const storage = require('../lib/s3-cache');

const empty = { defaultBucketId: 'local', buckets: [] };
const bucket = {
  id: 'test-media',
  name: 'Media',
  preset: 'r2',
  provider: 's3-compatible',
  baseUrl: 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com/',
  apiKey: randomUUID(),
  secretKey: randomUUID(),
  bucketName: 'test-media',
  pathPrefix: '/test/prefix/',
  region: 'auto',
  enabled: true,
};
const input = { defaultBucketId: bucket.id, buckets: [bucket] };

test('the legacy bulk deletion endpoint always returns Gone', async () => {
  const { POST } = require('../app/api/admin/picui/clear/route');
  assert.equal((await POST()).status, 410);
});

test('local is explicit, including when a legacy account is still present', () => {
  assert.deepEqual(resolveImageStorageConfig({ picui_base_url: 'https://example.test' }), empty);
  const legacy = { picui_base_url: 'https://example.test', picui_api_key: randomUUID() };
  assert.equal(resolveImageStorageConfig(legacy).buckets[0].provider, 'picui');
  assert.deepEqual(resolveImageStorageConfig({ ...legacy, image_storage_default_bucket_id: 'local' }), empty);
  const existing = { image_storage_buckets: JSON.stringify([bucket]) };
  assert.equal(resolveImageStorageConfig(existing).defaultBucketId, bucket.id);
  for (const id of ['local', 'missing']) {
    const state = resolveImageStorageConfig({ ...existing, image_storage_default_bucket_id: id });
    assert.equal(state.defaultBucketId, 'local');
    assert.equal(state.buckets[0].id, bucket.id);
  }
});

test('presets enforce official endpoints and allow custom S3 storage', () => {
  function normalized(change) {
    return normalizeImageStorage({ ...input, buckets: [{ ...bucket, ...change }] }, empty).buckets[0];
  }
  const r2 = normalized({});
  assert.equal(r2.region, 'auto');
  assert.equal(r2.baseUrl, bucket.baseUrl.slice(0, -1));
  assert.equal(r2.forcePathStyle, true);
  assert.equal(r2.pathPrefix, 'test/prefix');
  assert.equal(normalized({ baseUrl: bucket.baseUrl.replace('.r2.', '.eu.r2.') }).region, 'auto');
  assert.equal(awsEndpoint('cn-north-1'), 'https://s3.cn-north-1.amazonaws.com.cn');
  const aws = normalized({ preset: 'aws', region: 'us-west-2', baseUrl: awsEndpoint('us-west-2') });
  assert.equal(aws.forcePathStyle, false);
  assert.equal(aws.baseUrl, 'https://s3.us-west-2.amazonaws.com');
  const custom = normalized({ preset: 'custom', baseUrl: 'http://example.test:9000/s3/' });
  assert.equal(custom.baseUrl, 'http://example.test:9000/s3');
  for (const fields of [
    { baseUrl: 'https://example.test' }, { region: 'us-west-2' },
    { preset: 'aws', region: 'us-west-2', baseUrl: awsEndpoint('us-east-1') },
    { preset: 'custom', baseUrl: 'https://example.test?token=hidden' },
    { preset: 'custom', baseUrl: 'https://user:password@example.test' },
    { preset: 'custom', baseUrl: 'file:///invalid' }, { preset: 'other' },
    { bucketName: 'a/b' }, { pathPrefix: 'a/../b' }, { provider: 'picui' },
    { id: 'local' }, { id: '' }, { enabled: false }, { secretKey: '' },
  ]) assert.throws(() => normalized(fields), StorageSettingsError);
  assert.throws(() => normalizeImageStorage({ ...input, buckets: [bucket, bucket] }, empty), StorageSettingsError);
});

test('admin output hides credentials and keeps them only for an unchanged target', () => {
  const current = normalizeImageStorage(input, empty);
  const legacy = randomUUID();
  const result = settingsForAdmin({
    imageStorage: current, picuiApiKey: legacy, soraBackendToken: legacy, geminiApiKey: legacy,
    soraBackendPassword: legacy, videoProxyBaseUrl: legacy, giteeApiKey: legacy,
  });
  const output = JSON.stringify(result);
  for (const secret of [bucket.apiKey, bucket.secretKey, legacy]) assert.equal(output.includes(secret), false);
  const hidden = result.imageStorage.buckets[0];
  assert.equal(hidden.credentialsSaved, true);
  function update(changes) {
    return normalizeImageStorage({ ...input, buckets: [{ ...hidden, ...changes }] }, current).buckets[0];
  }
  const saved = update({ name: 'renamed' });
  assert.equal(saved.apiKey, bucket.apiKey);
  assert.equal(saved.secretKey, bucket.secretKey);
  assert.equal(saved.credentialsSaved, undefined);
  assert.equal(update({ apiKey: 'rotated', secretKey: 'new' }).secretKey, 'new');
  for (const change of [
    { apiKey: 'partial' }, { secretKey: 'partial' }, { bucketName: 'another' },
    { baseUrl: bucket.baseUrl.replace('a'.repeat(32), 'b'.repeat(32)) },
    { preset: 'custom', baseUrl: 'https://example.test' },
  ]) assert.throws(() => update(change), StorageSettingsError);
});

test('settings API checks admin, masks GET and POST, rejects invalid changes and preserves private values', async (t) => {
  require('next-auth');
  const auth = require.cache[require.resolve('next-auth')];
  const original = auth.exports;
  let role = 'user';
  auth.exports = { getServerSession: async () => ({ user: { role } }) };
  t.after(() => { auth.exports = original; });
  const { GET, POST } = require('../app/api/admin/settings/route');
  const post = (data) => POST(new Request('https://example.test/api/admin/settings', {
    method: 'POST', body: JSON.stringify(data),
  }));
  assert.equal((await GET()).status, 403);
  assert.equal((await post({ imageStorage: input })).status, 403);
  role = 'admin';
  const request = await post({ imageStorage: input });
  assert.equal(request.status, 200);
  assert.match(request.headers.get('cache-control'), /no-store/);
  for (const response of [request, await GET()]) {
    const data = (await response.json()).data;
    assert.equal(data.imageStorage.buckets[0].apiKey, '');
    assert.equal(data.imageStorage.buckets[0].secretKey, '');
    assert.equal(data.imageStorage.buckets[0].credentialsSaved, true);
    assert.equal(data.picuiApiKey, undefined);
    assert.equal(data.soraBackendToken, undefined);
  }
  assert.equal((await post({ imageStorage: { ...input, buckets: [] } })).status, 400);
  assert.equal((await post({ videoProxyEnabled: true, defaultBalance: 0 })).status, 200);
  assert.equal((await getSystemConfig()).videoProxyEnabled, undefined);
  assert.equal((await getImageStorageConfig()).buckets[0].secretKey, bucket.secretKey);
});

test('storage switching invalidates all cached settings, skips writes locally and preserves zero rewards', async (t) => {
  const sends = [];
  t.mock.method(storage, 'getS3Client', async () => ({
    send: async (command) => sends.push(command.input),
  }));
  await getPublicSystemConfig();
  await getImageStorageConfig();
  const current = await getSystemConfig();
  const imageStorage = normalizeImageStorage(input, empty);
  await updateSystemConfig({
    imageStorage,
    defaultBalance: 0,
    inviteSettings: { ...current.inviteSettings, inviteeBonusPoints: 0, inviterBonusPoints: 0 },
  });
  for (const config of [await getSystemConfig(), await getPublicSystemConfig()]) {
    assert.equal(config.defaultBalance, 0);
    assert.equal(config.inviteSettings.inviteeBonusPoints, 0);
    assert.equal(config.inviteSettings.inviterBonusPoints, 0);
  }
  assert.equal((await resolveDefaultImageBucket()).id, bucket.id);
  const url = await uploadBufferToImageBucket(Buffer.from('sample'), 'video/mp4', 'generation-id.mp4',
    { publicBaseUrl: 'https://example.test' });
  assert.equal(url, '/cache/s3?key=test%2Fprefix%2Fgeneration-id.mp4&bucket=test-media');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].Bucket, 'test-media');
  assert.equal(sends[0].Key, 'test/prefix/generation-id.mp4');
  assert.equal(sends[0].ContentType, 'video/mp4');
  assert.match(sends[0].CacheControl, /^private/);
  assert.equal(sends[0].ACL, undefined);
  await updateSystemConfig({ imageStorage: { ...imageStorage, defaultBucketId: 'local' } });
  assert.equal((await getSystemConfig()).imageStorage.defaultBucketId, 'local');
  assert.equal((await getImageStorageConfig()).buckets[0].id, bucket.id);
  assert.equal(await resolveDefaultImageBucket(), null);
  assert.equal(await uploadBufferToImageBucket(Buffer.from('sample'), 'image/png', 'no-upload.png'), null);
  assert.equal(sends.length, 1);
});

test('AWS SDK signs writes and reads historical objects after switching to local', async (t) => {
  let payload;
  const calls = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const url = new URL(request.url, 'http://localhost');
    calls.push({
      method: request.method,
      path: url.pathname,
      signed: request.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ') === true,
      private: request.headers['cache-control']?.includes('private'),
      length: request.headers['content-length'],
      mimeType: request.headers['content-type'],
      range: request.headers.range,
      hasKeyInUrl: request.url.includes(bucket.apiKey),
    });
    response.setHeader('etag', '"sample"');
    if (request.method === 'PUT') {
      payload = Buffer.concat(chunks);
      response.end();
    } else {
      response.writeHead(206, {
        'Content-Type': 'image/png',
        'Content-Range': 'bytes 0-2/6',
        'Content-Length': '3',
      });
      response.end(payload.subarray(0, 3));
    }
  });
  server.listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, 'listening');
  const custom = {
    ...bucket, preset: 'custom', region: 'us-west-2',
    baseUrl: 'http://127.0.0.1:' + server.address().port, forcePathStyle: true,
  };
  const imageStorage = normalizeImageStorage({ ...input, buckets: [custom] }, empty);
  await updateSystemConfig({ imageStorage });
  const result = await uploadToImageBucket('data:image/png;base64,c2FtcGxl', 'read-test.png');
  assert.equal(result, '/cache/s3?key=test%2Fprefix%2Fread-test.png&bucket=test-media');
  assert.equal(payload.toString(), 'sample');
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].private, true);
  await updateSystemConfig({ imageStorage: { ...imageStorage, defaultBucketId: 'local' } });
  assert.equal(await resolveDefaultImageBucket(), null);
  const pointer = storage.bucketPointer(result, 'read-test');
  assert.equal(storage.bucketPointer(result, 'unrelated-id'), null);
  const response = await storage.fetchBucketObject(pointer, new Request('https://example.test', {
    headers: { range: 'bytes=0-2' },
  }));
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-2/6');
  assert.equal(await response.text(), 'sam');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[1].range, 'bytes=0-2');
  for (const call of calls) {
    assert.equal(call.signed, true);
    assert.equal(call.hasKeyInUrl, false);
    assert.equal(call.path, '/test-media/test/prefix/read-test.png');
  }
  await updateSystemConfig({ imageStorage });
  const stream = Readable.from([Buffer.alloc(512 * 1024, 1), Buffer.alloc(512 * 1024, 2)]);
  const url = await uploadStreamToImageBucket(stream, 1024 * 1024, 'video/mp4', 'clip.mp4');
  assert.equal(url, '/cache/s3?key=test%2Fprefix%2Fclip.mp4&bucket=test-media');
  assert.equal(calls.length, 3);
  assert.equal(calls[2].signed, true);
  assert.equal(calls[2].length, '1048576');
  assert.equal(calls[2].mimeType, 'video/mp4');
  assert.equal(calls[2].path, '/test-media/test/prefix/clip.mp4');
  assert.equal(payload.length, 1024 * 1024);
  assert.equal(payload[0], 1);
  assert.equal(payload[payload.length - 1], 2);
});

test('stream uploads fail closed for invalid lengths, failed source, or local storage', async (t) => {
  const sent = [];
  t.mock.method(storage, 'getS3Client', async () => ({
    send: async (command) => {
      sent.push(command.input.Key);
      for await (const chunk of command.input.Body) assert.ok(chunk.length);
    },
  }));
  await updateSystemConfig({ imageStorage: normalizeImageStorage(input, empty) });
  for (const size of [0, 2, 8]) {
    const stream = Readable.from([Buffer.from('four')]);
    await assert.rejects(uploadStreamToImageBucket(stream, size, 'video/mp4', 'failed.mp4'));
    assert.equal(stream.destroyed, true);
  }
  const failed = Readable.from((async function* () {
    yield Buffer.from('partial');
    throw new Error('failed source');
  })());
  await assert.rejects(uploadStreamToImageBucket(failed, 12, 'video/mp4', 'failed.mp4'));
  assert.equal(failed.destroyed, true);
  await updateSystemConfig({ imageStorage: empty });
  const local = Readable.from([Buffer.alloc(1024 * 1024)]);
  await assert.rejects(uploadStreamToImageBucket(local, 1024 * 1024, 'video/mp4', 'local.mp4'));
  assert.equal(local.destroyed, true);
  assert.equal(sent.some((key) => key.endsWith('local.mp4')), false);
});
