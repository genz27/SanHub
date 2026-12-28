require('./load-typescript.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID, randomBytes } = require('node:crypto');
const { NextRequest } = require('next/server');
const storage = require('../lib/s3-cache');
const config = require('../lib/db/system-config-image-storage');
const { isEdgeBucket } = require('../lib/r2-edge');
const { streamProtectedMedia } = require('../lib/protected-media');
const { serviceContent, SERVICE_OWNER } = require('../lib/v1-media');

const id = randomUUID();
const host = 'media.example.test';
const base = 'https://' + host;
const path = '/api/media/' + id;
const key = 'private/' + id + '.jpg';
const pointer = '/cache/s3?bucket=test&key=';
const secret = randomBytes(32).toString('hex');
const account = 'a'.repeat(32);
const bucket = { enabled: true, id: 'test', preset: 'r2', provider: 's3-compatible',
  baseUrl: 'https://' + account + '.r2.cloudflarestorage.com', bucketName: 'media', pathPrefix: 'private' };
const make = (path, headers = {}, method = 'GET') => new NextRequest(base + path, { method, headers });

async function setup(t) {
  Object.assign(process.env, { R2_EDGE_SECRET: secret, R2_EDGE_ACCOUNT_ID: account,
    R2_EDGE_BUCKET: bucket.bucketName, V1_API_KEY: randomUUID() });
  const { default: worker } = await import('../workers/media/index.mjs');
  const state = { user: { id: 'owner', role: 'user' }, bucket, reads: [], checks: [], originReads: 0,
    record: { id, userId: 'owner', type: 'gemini-image', resultUrl: pointer + key,
      referenceImages: [pointer + 'private/' + id + '-ref-0.png'] } };
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => state.user && { user: state.user });
  t.mock.method(require('../lib/db/user-session'), 'getUserById', async () => state.user);
  t.mock.method(require('../lib/db/generation-lookup-reads'), 'getGenerationMedia', async () => state.record);
  t.mock.method(config, 'getImageStorageConfig', async () => ({ buckets: [state.bucket] }));
  t.mock.method(storage, 'fetchBucketObject', async () => {
    state.originReads++;
    return new Response('inline', { headers: { 'Content-Type': 'image/jpeg' } });
  });
  const route = require('../app/api/media/[id]/route');
  const object = name => ({
    httpEtag: '"etag"', etag: 'etag', uploaded: new Date(0), size: 5,
    httpMetadata: { contentType: name.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg' },
  });
  const read = async (name, head) => {
    if (!head) state.reads.push(name);
    return { ...object(name), body: head ? null : new Response('bytes').body };
  };
  const env = { MEDIA_HOST: host, R2_EDGE_SECRET: secret, R2_EDGE_BUCKET: bucket.bucketName,
    MEDIA: { head: name => read(name, true), get: name => read(name, false) } };
  const run = request => route.GET(request, { params: Promise.resolve({ id }) });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const req = new NextRequest(url, options);
    const response = req.nextUrl.pathname === path ? await run(req) : await serviceContent(req, id, url.includes('/videos/'));
    state.checks.push({ req, response });
    return state.override || response;
  });
  const edge = (suffix = '', headers, method) => worker.fetch(make(path + suffix, headers, method), env, { waitUntil() {} });
  const api = (kind, headers) => worker.fetch(make('/api/v1/' + kind + '/' + id + '/content', headers), env, { waitUntil() {} });
  return { edge, env, state, run, api };
}

test('the origin authorizes web reads without sending object bodies, secrets or storage keys to clients', async t => {
  const { state, edge, run } = await setup(t);
  const res = await edge('?preview=1&key=bad&bucket=wrong', {
    cookie: 'session=test', authorization: 'bad', 'x-sanhub-edge': 'client', 'x-sanhub-asset': 'client',
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'bytes');
  assert.equal(res.headers.get('x-sanhub-delivery'), 'r2-edge');
  assert.equal(res.headers.has('x-sanhub-asset'), false);
  const [{ req, response }] = state.checks;
  assert.equal(response.status, 204);
  assert.equal(response.body, null);
  assert.equal(req.headers.get('cookie'), 'session=test');
  assert.equal(req.headers.has('authorization'), false);
  assert.equal(req.headers.has('x-sanhub-asset'), false);
  assert.ok(!req.headers.get('x-sanhub-edge').includes(secret));
  assert.equal((await run(make(path))).status, 503);
  assert.equal((await run(make(path, { 'X-SanHub-Edge': 'forged' }))).status, 503);
  assert.equal((await edge('?download=1&preview=1')).status, 200);
  assert.equal((await edge('?input=0&download=1')).status, 200);
  const head = await edge('', {}, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.deepEqual(state.reads, [key + '.preview.jpg', key, 'private/' + id + '-ref-0.png']);
  assert.equal(state.originReads, 0);
});

test('every read is authorized before cache or R2, including disabled, deleted and cross-account records', async t => {
  const { state, edge, env } = await setup(t);
  assert.equal((await edge()).status, 200);
  state.user = null;
  assert.equal((await edge()).status, 401);
  state.user = { id: 'other', role: 'user' };
  assert.equal((await edge('?download=1')).status, 403);
  assert.equal((await edge('?input=0')).status, 403);
  state.user = { id: 'owner', role: 'user', disabled: true };
  assert.equal((await edge('?preview=1')).status, 401);
  state.user = { id: 'admin', role: 'admin' };
  assert.equal((await edge()).status, 200);
  state.bucket = { ...bucket, enabled: false };
  assert.equal((await edge()).status, 502);
  state.bucket = { ...bucket, baseUrl: bucket.baseUrl.replace(account, 'b'.repeat(32)) };
  assert.equal((await edge()).status, 503);
  state.bucket = bucket;
  env.R2_EDGE_BUCKET = 'other';
  assert.equal((await edge()).status, 502);
  env.R2_EDGE_BUCKET = bucket.bucketName;
  state.record.resultUrl = pointer + 'other/' + id + '.jpg';
  assert.equal((await edge()).status, 502);
  state.record = null;
  assert.equal((await edge()).status, 404);
  assert.deepEqual(state.reads, [key, key]);
  assert.equal(state.originReads, 0);
});

test('old descriptors, wrong shared credentials and synthetic cache paths fail closed', async t => {
  const { state, edge, env } = await setup(t);
  assert.equal((await edge()).status, 200);
  state.override = state.checks[0].response;
  assert.equal((await edge()).status, 502);
  state.override = null;
  env.R2_EDGE_SECRET = randomBytes(32).toString('hex');
  assert.equal((await edge()).status, 503);
  const { default: worker } = await import('../workers/media/index.mjs');
  assert.equal((await worker.fetch(make('/api/media/_edge/any'), env, {})).status, 404);
  assert.equal(state.checks.length, 3);
  assert.equal(state.reads.length, 1);
  assert.equal(state.originReads, 0);
});

test('service keys only see service output and explicit inline generation still gets the original body', async t => {
  const { state, api } = await setup(t);
  const auth = { authorization: 'Bearer ' + process.env.V1_API_KEY, cookie: 'ignored=1' };
  assert.equal((await api('images', {})).status, 401);
  assert.equal((await api('images', auth)).status, 404);
  state.record.userId = SERVICE_OWNER;
  const res = await api('images', auth);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('vary'), 'Authorization');
  assert.equal(state.checks.at(-1).req.headers.has('cookie'), false);
  assert.equal((await api('videos', auth)).status, 404);
  state.record.type = 'sora-video';
  state.record.resultUrl = pointer + key + '.mp4';
  assert.equal((await api('videos', auth)).status, 200);
  assert.equal(state.originReads, 0);
  assert.deepEqual(state.reads, [key, key + '.mp4']);
  assert.equal(await (await streamProtectedMedia(make('/'), pointer + key, id, false, 'inline')).text(), 'inline');
  assert.equal(state.originReads, 1);
});

test('non-R2 storage and deployments without the Worker keep authenticated delivery', async t => {
  const { state, run } = await setup(t);
  assert.ok(isEdgeBucket(bucket));
  state.bucket = { ...bucket, preset: 'aws', baseUrl: 'https://s3.us-west-2.amazonaws.com' };
  assert.ok(!isEdgeBucket(state.bucket));
  assert.equal((await run(make(path + '?download=1'))).status, 200);
  state.bucket = bucket;
  for (const name of ['R2_EDGE_BUCKET', 'R2_EDGE_SECRET', 'R2_EDGE_ACCOUNT_ID']) delete process.env[name];
  assert.ok(!isEdgeBucket(bucket));
  assert.equal((await run(make(path + '?download=1'))).status, 200);
  assert.equal(state.originReads, 2);
});
