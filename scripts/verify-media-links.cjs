// node --test scripts/verify-media-links.cjs
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { NextRequest } = require('next/server');
const { withMediaLinks, renewMediaLinks } = require('../lib/media-links');
const { POST } = require('../app/api/user/media-links/route');
const { postgresSql } = require('../lib/db-adapter-postgres');
const context = { params: Promise.resolve({ id: 'image' }) };

async function fixture(t, dialect = 'sqlite') {
  process.env.DB_TYPE = dialect;
  process.env.SQLITE_PATH = ':memory:';
  process.env.R2_EDGE_ACCOUNT_ID = 'c'.repeat(32);
  process.env.R2_EDGE_BUCKET = 'photos';
  process.env.R2_EDGE_SECRET = randomUUID();
  let connection;
  if (dialect === 'postgres') {
    assert.equal(process.env.PGHOST, '127.0.0.1');
    assert.equal(process.env.PGDATABASE, 'sanhub_test');
    const pg = new (require('pg').Client)();
    await pg.connect();
    connection = { execute: async (sql, args) => [(await pg.query(postgresSql(sql), args)).rows] };
    t.after(() => pg.end());
  } else {
    connection = new (require('../lib/db-adapter-sqlite').SQLiteAdapter)();
    t.after(() => connection.close());
  }
  t.mock.method(require('../lib/db/ready'), 'ensureDatabase', async () => {});
  t.mock.method(require('../lib/db/connection'), 'getAdapter', () => connection);
  const accounts = { session: { user: { id: 'owner', role: 'user' } } };
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => accounts.session);
  const bucket = {
    id: 'store', provider: 's3-compatible', preset: 'r2', enabled: true,
    bucketName: 'photos', pathPrefix: 'files', baseUrl: 'https://' + process.env.R2_EDGE_ACCOUNT_ID + '.r2.cloudflarestorage.com',
    apiKey: randomUUID(), secretKey: randomUUID(),
  };
  t.mock.method(require('../lib/db/system-config-image-storage'), 'getImageStorageConfig', async () => ({ buckets: [bucket] }));
  await connection.execute('CREATE TEMP TABLE users(id text PRIMARY KEY, role text, disabled smallint)');
  await connection.execute('CREATE TEMP TABLE generations(id text PRIMARY KEY, user_id text, status text, params text, result_url text)');
  await connection.execute("INSERT INTO users VALUES ('owner','user',0),('other','user',0),('staff','moderator',0),('root','admin',0)");
  const pointer = name => '/cache/s3?bucket=store&key=files/' + name;
  const add = async (id, owner, url, params = {}, status = 'completed') =>
    connection.execute('INSERT INTO generations VALUES (?, ?, ?, ?, ?)', [id, owner, status, JSON.stringify(params), url]);
  await add('image', 'owner', pointer('image.webp'), {
    referenceImages: [pointer('image-ref-0.jpg'), 'db:1'], sourceGenerationId: 'legacy', sourceVideoGenerationId: 'video',
  });
  await add('video', 'owner', pointer('video.mp4'));
  await add('legacy', 'owner', 'file:legacy.jpg');
  await add('alien', 'other', pointer('alien.jpg'));
  await add('invalid', 'owner', pointer('alien.jpg'), {
    referenceImages: [pointer('alien-ref-0.png')], sourceVideoGenerationId: 'alien',
  });
  await add('failed', 'owner', pointer('failed.jpg'), { referenceImages: [pointer('failed-ref-0.jpg')] }, 'failed');
  await add('external', 'owner', 'https://untrusted.invalid/secret');
  const stable = {
    id: 'image', status: 'completed', userId: 'owner', resultUrl: '/api/media/image', params: {
      previewUrl: '/api/media/image?preview=1', referenceImages: ['/api/media/image?input=0', '/api/media/image?input=1'], model: 'Test',
    },
  };
  return { connection, accounts, stable, bucket };
}

function expectDirect(url, filename) {
  const parsed = new URL(url);
  assert.equal(parsed.hostname, process.env.R2_EDGE_ACCOUNT_ID + '.r2.cloudflarestorage.com');
  assert.equal(parsed.pathname, '/photos/files/' + filename);
  assert.equal(parsed.searchParams.get('X-Amz-Expires'), '900');
  assert.ok(parsed.searchParams.has('X-Amz-Signature'));
}

for (const dialect of ['sqlite', 'postgres']) {
  test(dialect + ' signs a page in one query, rechecking ownership, live roles and revocation', {
    skip: dialect === 'postgres' && process.env.SANHUB_TEST_POSTGRES !== '1',
  }, async t => {
    const { connection, stable, bucket } = await fixture(t, dialect);
    const query = t.mock.method(connection, 'execute');
    const data = await renewMediaLinks('owner', ['image', 'video', 'alien', 'external', 'invalid', 'failed', 'missing']);
    assert.equal(query.mock.callCount(), 1);
    const byId = Object.fromEntries(data.map(x => [x.id, x]));
    assert.equal(data.length, 5);
    assert.equal(byId.alien, undefined);
    assert.equal(byId.missing, undefined);
    const { params, resultUrl } = byId.image;
    expectDirect(resultUrl, 'image.webp');
    expectDirect(params.previewUrl, 'image.webp.preview.jpg');
    expectDirect(params.referenceImages[0], 'image-ref-0.jpg');
    assert.equal(params.referenceImages[1], '/api/media/image?input=1');
    assert.equal(params.sourceImageUrl, '/api/media/legacy');
    expectDirect(params.sourceVideoUrl, 'video.mp4');
    expectDirect(params.sourceVideoDownloadUrl, 'video.mp4');
    assert.ok(new URL(params.sourceVideoDownloadUrl).searchParams.get('response-content-disposition').startsWith('attachment;'));
    expectDirect(byId.video.resultUrl, 'video.mp4');
    assert.ok(new URL(params.downloadUrl).searchParams.get('response-content-disposition').startsWith('attachment;'));
    assert.ok(params.mediaExpiresAt <= Date.now() + 900_000 && params.mediaExpiresAt > Date.now() + 830_000);
    assert.equal(byId.external.resultUrl, '/api/media/external');
    assert.equal(byId.invalid.resultUrl, '/api/media/invalid');
    assert.equal(byId.invalid.params.sourceVideoUrl, undefined);
    assert.equal(byId.invalid.params.referenceImages[0], '/api/media/invalid?input=0');
    assert.equal(byId.failed.resultUrl, '');
    expectDirect(byId.failed.params.referenceImages[0], 'failed-ref-0.jpg');
    const output = JSON.stringify(data);
    for (const value of [bucket.secretKey, process.env.R2_EDGE_SECRET, 'untrusted.invalid', 'alien.jpg', '/cache/s3?']) {
      assert.ok(!output.includes(value));
    }
    const [projected] = await withMediaLinks([stable], 'owner');
    expectDirect(projected.resultUrl, 'image.webp');
    assert.equal(projected.params.model, stable.params.model);
    assert.equal(stable.resultUrl, '/api/media/image');
    assert.equal(stable.params.mediaExpiresAt, undefined);
    assert.deepEqual(await renewMediaLinks('staff', ['image']), []);
    assert.equal((await renewMediaLinks('root', ['image', 'alien'])).length, 2);
    await connection.execute("UPDATE users SET role='user' WHERE id='root'");
    assert.deepEqual(await renewMediaLinks('root', ['image']), []);
    await connection.execute("UPDATE users SET disabled=1 WHERE id='owner'");
    assert.deepEqual(await renewMediaLinks('owner', ['image']), []);
    await connection.execute("DELETE FROM generations WHERE id='image'");
    await connection.execute("UPDATE users SET disabled=0 WHERE id='owner'");
    assert.deepEqual(await renewMediaLinks('owner', ['image']), []);
  });
}

test('renewal accepts bounded IDs only, requires a session and never caches capabilities', async t => {
  const { accounts } = await fixture(t);
  const send = (body, headers = {}) => POST(new Request('https://app.invalid/api/user/media-links', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }));
  const response = await send({ ids: ['image', 'image', 'alien'], key: 'manual.jpg', role: 'admin' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const items = (await response.json()).data;
  assert.equal(items.length, 1);
  expectDirect(items[0].resultUrl, 'image.webp');
  for (const ids of [[], {}, [null], ['../other'], ['image?input=1'], ['x'.repeat(129)], Array(101).fill('a')]) {
    assert.equal((await send({ ids })).status, 400);
  }
  assert.equal((await send({ ids: ['image'], padding: 'x'.repeat(16384) })).status, 400);
  assert.equal((await send({ ids: ['image'] }, { 'sec-fetch-site': 'cross-site' })).status, 400);
  assert.equal((await send({ ids: ['image'] }, { 'content-type': 'text/plain' })).status, 400);
  accounts.session = null;
  assert.equal((await send({ ids: ['image'] })).status, 401);
});

test('completed status and history use the same projection as the first server render', async t => {
  const { stable } = await fixture(t);
  t.mock.method(require('../lib/db/generation-lookup-reads'), 'getGenerationStatus', async () => stable);
  t.mock.method(require('../lib/db/generation-list-reads'), 'getUserGenerations', async () => [stable]);
  const status = await require('../app/api/generate/status/[id]/route').GET(null, context);
  const history = await require('../app/api/user/history/route').GET(new NextRequest('https://app.invalid/api/user/history'));
  for (const r of [status, history]) {
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /no-store/);
  }
  expectDirect((await status.json()).data.url, 'image.webp');
  expectDirect((await history.json()).data[0].resultUrl, 'image.webp');
  delete process.env.R2_EDGE_BUCKET;
  assert.equal((await withMediaLinks([stable], 'owner'))[0], stable);
});
