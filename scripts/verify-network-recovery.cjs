// node --test scripts/verify-network-recovery.cjs
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readApiJson, isNetworkMessage } = require('../lib/client-network');
const { submissionIntent, submissionStatusId, submitStudioGeneration } = require('../lib/generation-submit');

test('raw browser errors match without rewriting upstream details', () => {
  for (const message of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) {
    assert.equal(isNetworkMessage(message), true);
  }
  assert.equal(isNetworkMessage('Meta API HTTP 502: Failed to fetch source'), false);
  assert.equal(isNetworkMessage('Failed to fetch history'), false);
});

test('only identical inputs retain an unconfirmed request ID', () => {
  const files = [new File(['a'], 'asset.png'), new File(['b'], 'asset.png')];
  const first = submissionIntent(undefined, 'image-a', files);
  assert.equal(submissionIntent(first, 'image-a', files.slice()).id, first.id);
  assert.notEqual(submissionIntent(first, 'image-b', files).id, first.id);
  assert.notEqual(submissionIntent(first, 'image-a', files.slice().reverse()).id, first.id);
  assert.notEqual(submissionIntent(first, 'image-a', [new File(['c'], 'asset.png'), files[1]]).id, first.id);
  assert.notEqual(submissionIntent(first, 'image-a', []).id, first.id);
  assert.notEqual(submissionIntent(undefined, 'image-a', files).id, first.id);
});

test('browser status IDs match real admissions and isolate owners and media kinds', async t => {
  process.env.DB_TYPE = 'sqlite';
  process.env.SQLITE_PATH = ':memory:';
  process.env.ADMIN_EMAIL = 'network-test@example.test';
  process.env.ADMIN_PASSWORD = randomUUID();
  const { getAdapter } = require('../lib/db/connection');
  await require('../lib/db/ready').ensureDatabase();
  const { admitGeneration } = require('../lib/db/generation-client-request');
  const db = getAdapter();
  t.after(() => db.close());
  const userId = randomUUID(), clientRequestId = randomUUID();
  await db.execute('INSERT INTO users (id,email,password,name,balance,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    [userId, userId + '@example.test', 'none', 'test', 30, 0, 0]);
  for (const [kind, type] of [['image', 'gemini-image'], ['video', 'sora-video']]) {
    const request = { userId, type, params: { modelId: randomUUID(), clientRequestId },
      status: 'pending', cost: 10, prompt: 'test', balancePrecharged: true, resultUrl: '' };
    const { generation } = await admitGeneration(request);
    assert.equal(await submissionStatusId(userId, kind, clientRequestId), generation.id);
    assert.notEqual(await submissionStatusId(randomUUID(), kind, clientRequestId), generation.id);
    assert.equal((await admitGeneration(request)).created, false);
  }
  assert.equal((await db.execute('SELECT balance FROM users WHERE id = ?', [userId]))[0][0].balance, 10);
});

test('lost POST response, broken body and unavailable proxy recover by GET only', async t => {
  const userId = randomUUID(), requestId = randomUUID();
  const id = await submissionStatusId(userId, 'video', requestId);
  const form = new FormData();
  form.set('clientRequestId', requestId);
  for (const result of [new TypeError('Failed to fetch'), new Response('{'), new Response('<html>', {status: 502})]) {
    const calls = [];
    const mock = t.mock.method(global, 'fetch', async (url, init) => {
      calls.push([url,init.method]);
      if (init.method === 'POST') {
        assert.equal(init.body, form);
        if (result instanceof Error) throw result;
        return result;
      }
      return Response.json({data: {id, type:'sora-video', status:'processing'}});
    });
    let checking = 0;
    const job = await submitStudioGeneration('video', form, requestId, userId, () => checking++);
    assert.equal(job.id, id);
    assert.equal(checking, 1);
    assert.deepEqual(calls, [['/api/generate/sora','POST'], ['/api/generate/status/'+id,'GET']]);
    mock.mock.restore();
  }
});

test('explicit rejection, oversized upload and provider detail do not replay writes', async t => {
  for (const status of [400,401,402,409,413,429,500,502]) {
    const mock = t.mock.method(global,'fetch',async () => Response.json({error:'Upstream detail'}, {status}));
    await assert.rejects(submitStudioGeneration('image','{}',randomUUID(),randomUUID(),assert.fail),
      status === 413 ? /上传请求过大/ : /Upstream detail/);
    assert.equal(mock.mock.callCount(),1);
    mock.mock.restore();
  }
});

test('a different status ID cannot confirm an interrupted request', async t => {
  const mock = t.mock.method(global,'fetch',async (_url, init) => {
    if (init.method === 'POST') throw new TypeError('Load failed');
    return Response.json({data: {id:randomUUID(), type:'gemini-image', status:'completed'}});
  });
  const job = await submitStudioGeneration('image','{}',randomUUID(),randomUUID(),()=>{});
  assert.equal(job,null);
  assert.equal(mock.mock.callCount(),2);
});

test('read retries transient failure, honors Retry-After and avoids retrying permanent errors', async t => {
  const delays = [];
  const original = setTimeout;
  t.mock.method(global, 'setTimeout', (fn, ms) => {
    if (ms === 20000) return original(fn,ms);
    delays.push(ms);
    return original(fn,0);
  });
  const queue = [new TypeError('Failed to fetch'),new Response('down',{status:503,headers:{'Retry-After':'4'}}),
    Response.json({ok:true}), Response.json({error:'Access denied'},{status:403}),
    Response.json({error:'Missing'},{status:404}),Response.json({error:'Wait'},{status:429,headers:{'Retry-After':'90'}})];
  const mock = t.mock.method(global, 'fetch', async (_url, init) => {
    assert.equal(init.method, 'GET');
    const response = queue.shift();
    if (response instanceof Error) throw response;
    return response;
  });
  assert.deepEqual(await readApiJson('/api/user/history'),{ok:true});
  assert.equal(delays.length,2);
  assert.ok(delays[0] >= 800);
  assert.equal(delays[1],4000);
  for (const reason of [/Access denied/,/Missing/,/Wait/]) await assert.rejects(readApiJson('/api/user/history'),reason);
  assert.equal(mock.mock.callCount(),6);
});

test('aborting a read during backoff prevents any further attempts', async t => {
  const controller = new AbortController();
  const mock = t.mock.method(global, 'fetch', async () => { throw new TypeError('Failed to fetch'); });
  const pending = readApiJson('/api/user/history', { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, {name:'AbortError'});
  await assert.rejects(readApiJson('/api/user/history', { signal: controller.signal }), {name:'AbortError'});
  assert.equal(mock.mock.callCount(),1);
});
