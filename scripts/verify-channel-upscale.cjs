// Local fixtures only. Needs ffmpeg on PATH or FFMPEG_PATH. Never contacts a provider.
require('./load-typescript.cjs');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { NextRequest } = require('next/server');
const postgres = process.env.SANHUB_TEST_UPSCALE_PG === '1';
if (postgres) {
  assert.equal(process.env.PGDATABASE, 'sanhub_test');
  assert.equal(process.env.PGHOST, '127.0.0.1');
}
Object.assign(process.env, {
  DB_TYPE: postgres ? 'postgres' : 'sqlite', SQLITE_PATH: ':memory:',
  ADMIN_EMAIL: 'test@localhost.invalid', ADMIN_PASSWORD: randomUUID(), NEXTAUTH_SECRET: randomUUID(),
});
const { getAdapter } = require('../lib/db/connection');
const { getSafeImageModels } = require('../lib/db/image-catalog');
const { getImageModelWithChannel } = require('../lib/db/image-catalog-runtime');
const { createImageModel, deleteImageChannel } = require('../lib/db/image-channels');
const { readUpscaleKey } = require('../lib/db/image-upscale');
const admin = require('../app/api/admin/image-channels/route');
const { imageDefaults } = require('../lib/media-providers');
const { generateImage, upscaleIntent } = require('../lib/image-generator');
const { imageRequestOptions } = require('../lib/image-request');
const { finishImage } = require('../lib/runware-upscale');
const api = 'https://fixture.invalid/v1';
const cdn = 'https://im.runware.ai/fixture.png';
const success = (taskUUID, imageURL = cdn) => Response.json({ data: [{ taskUUID, status: 'success', imageURL }] });
function pngResponse(init, png) {
  assert.equal(init.method, 'GET');
  assert.equal(init.headers, undefined);
  assert.equal(init.redirect, 'error');
  return new Response(Buffer.from(png, 'base64'), { headers: { 'Content-Type': 'image/png' } });
}
const key = () => 'rw_' + randomUUID().replaceAll('-', '');
const first = key();
const both = { upscale2k: true, upscale4k: true };
const request = (body, method = 'POST') => new NextRequest(api, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
function image(size, codec = 'png') {
  return execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=' + size + ':r=1:d=1',
    '-frames:v', '1', '-threads', '1', '-c:v', codec, '-f', 'image2pipe', '-',
  ]).toString('base64');
}
async function channel(type, apiModel, settings = { ...both, upscaleApiKey: first }) {
  const input = { type, name: apiModel, apiKey: randomUUID(), baseUrl: api, ...settings };
  const response = await admin.POST(request(input));
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal('upscaleApiKey' in data || 'apiKey' in data || 'sealed_key' in data, false);
  const saved = await createImageModel({
    ...imageDefaults(type, apiModel), name: apiModel, apiModel, enabled: true, channelId: data.id,
  });
  return { id: data.id, modelId: saved.id, userKey: input.apiKey };
}
const login = t => t.mock.method(require('next-auth/next'), 'getServerSession', async () => ({ user: { role: 'admin' } }));
after(async () => getAdapter().close());

test('admin-only flags, sealed key, retention, rotation, revocation and cache invalidation', async t => {
  const auth = login(t);
  const type = 'openai-compatible';
  const input = { type, baseUrl: api, name: 'test', apiKey: randomUUID(), ...both };
  assert.equal((await admin.POST(request(input))).status, 400);
  assert.equal((await admin.POST(request({ ...input, upscaleApiKey: 'bad' }))).status, 400);
  const { id, modelId } = await channel(type, 'gpt-image-2.6');
  const update = settings => admin.PUT(request({ id, ...settings }, 'PUT'));
  const visible = async () => (await getSafeImageModels(true)).find(m => m.id === modelId);
  const raw = JSON.stringify((await getAdapter().execute('SELECT * FROM image_channel_upscale'))[0]);
  assert.ok(!raw.includes(first));
  assert.equal((await readUpscaleKey(id, '2K')) === first, true);
  const list = await (await admin.GET()).json();
  assert.ok(list.data.find(c => c.id === id).hasUpscaleKey);
  assert.ok(!JSON.stringify(list).includes(first));
  const model = await visible();
  assert.deepEqual(model.imageSizes, ['1K', '2K', '4K']);
  assert.equal(model.defaultImageSize, '1K');
  assert.equal(model.resolutions['16:9']['4K'], '4096x2304');
  assert.equal(model.resolutions['9:16']['2K'], '1152x2048');
  assert.equal(model.costPerGeneration, 10);
  assert.ok(!JSON.stringify(model).includes(first));
  assert.equal((await update({ ...both, upscale4k: false, upscaleApiKey: '' })).status, 200);
  assert.deepEqual((await visible()).imageSizes, ['1K', '2K']);
  assert.ok(await readUpscaleKey(id, '2K') === first);
  await assert.rejects(readUpscaleKey(id, '4K'));
  const { model: runtime } = await getImageModelWithChannel(modelId);
  assert.throws(() => imageRequestOptions(type, runtime, { imageSize: '4K' }, 0, 'test'));
  const next = key();
  assert.equal((await update({ ...both, upscale2k: false, upscaleApiKey: next })).status, 200);
  assert.ok(await readUpscaleKey(id, '4K') === next);
  assert.deepEqual((await visible()).imageSizes, ['1K', '4K']);
  assert.equal((await update({ ...both, clearUpscaleKey: true })).status, 400);
  assert.equal((await update({ upscale2k: false, upscale4k: false, clearUpscaleKey: true })).status, 200);
  await assert.rejects(readUpscaleKey(id, '4K'));
  assert.deepEqual((await visible()).imageSizes, []);
  assert.equal((await update(both)).status, 400);
  auth.mock.mockImplementation(async () => ({ user: { role: 'user' } }));
  assert.equal((await update({ ...both, upscaleApiKey: next })).status, 403);
  assert.equal((await admin.GET()).status, 403);
  assert.equal(await deleteImageChannel(id), true);
});

test('native tier support is untouched', async t => {
  login(t);
  const { modelId } = await channel('gemini', 'gemini-3.1-flash-image');
  const config = await getImageModelWithChannel(modelId);
  assert.equal(config.upscale, undefined);
  assert.deepEqual(config.model.imageSizes, ['512', '1K', '2K', '4K']);
});

test('GPT and Muse keep their base requests and return only the final PNG including auto and edits', async t => {
  login(t);
  const calls = [];
  const source = image('1254x1254');
  const png2 = image('2048x2048');
  const png4 = image('4096x2304');
  const wide = image('1536x864', 'libwebp');
  let origin, credentials;
  t.mock.method(global, 'fetch', async (url, init) => {
    if (url === cdn) return pngResponse(init, calls.at(-1)[0].upscaleFactor === 2 ? png2 : png4);
    const payload = JSON.parse(init.body);
    calls.push(payload);
    if (url === 'https://api.runware.ai/v1') {
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization === 'Bearer ' + first, true);
      const [job] = payload;
      assert.equal(job.taskType, 'upscale');
      assert.match(job.taskUUID, /^[\da-f-]{14}4[\da-f-]{21}$/);
      assert.equal(job.model, 'runware:504@1');
      assert.equal(job.outputFormat, 'PNG');
      assert.equal(job.outputType, 'URL');
      assert.equal(job.deliveryMethod, 'async');
      assert.equal(job.ttl, 60);
      assert.equal(job.includeCost, true);
      assert.deepEqual(Object.keys(job.inputs), ['image']);
      const bytes = Buffer.from(job.inputs.image.split(',')[1], 'base64');
      assert.equal(bytes.readUInt32BE(16), 1024);
      assert.equal(bytes.readUInt32BE(20), job.upscaleFactor === 2 ? 1024 : 576);
      return success(job.taskUUID);
    }
    assert.ok(init.headers.Authorization === 'Bearer ' + credentials);
    assert.equal(payload.imageSize, undefined);
    return Response.json({ data: [{ b64_json: origin }] });
  });
  for (const [type, name] of [['openai-compatible', 'gpt-image-2.6'], ['meta', 'muse-image-2.0']]) {
    const { modelId, userKey } = await channel(type, name);
    credentials = userKey;
    origin = source;
    const config = await getImageModelWithChannel(modelId);
    const { model } = config;
    const generate = (params, images = []) => generateImage({
      ...upscaleIntent(config, params.imageSize),
      modelId, prompt: 'fixture', images, ...imageRequestOptions(type, model, params, images.length, 'fixture'),
    });
    calls.length = 0;
    const one = await generate({ imageSize: '1K' });
    assert.ok(one.url === 'data:image/png;base64,' + source);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].size, '1024x1024');
    const two = await generate({ size: 'auto', imageSize: '2K' });
    assert.equal(calls[1].size, 'auto');
    assert.equal(calls[2][0].upscaleFactor, 2);
    assert.ok(two.url === 'data:image/png;base64,' + png2);
    origin = wide;
    const four = await generate({ aspectRatio: '16:9', imageSize: '4K' },
      type === 'meta' ? [{ mimeType: 'image/png', data: source }] : []);
    assert.equal(calls[3].size, '1536x864');
    if (type === 'meta') assert.equal(calls[3].images.length, 1);
    assert.equal(calls[4][0].upscaleFactor, 4);
    assert.notEqual(calls[2][0].taskUUID, calls[4][0].taskUUID);
    assert.ok(four.url === 'data:image/png;base64,' + png4);
    assert.equal(four.cost, 10);
    assert.equal(calls.length, 5);
  }
});

test('async acknowledgement, processing and final PNG share one task ID', async t => {
  const source = 'data:image/png;base64,' + image('1024x1024');
  const job = { tier: '2K', key: first, taskUUID: randomUUID() };
  const calls = [];
  const png = image('2048x2048');
  t.mock.method(global, 'fetch', async (url, init) => {
    if (url === cdn) return pngResponse(init, png);
    const [body] = JSON.parse(init.body);
    calls.push(body);
    assert.equal(body.taskUUID, job.taskUUID);
    if (calls.length === 1) return Response.json({ data: [{ taskUUID: body.taskUUID, taskType: 'upscale' }] });
    assert.deepEqual(body, { taskType: 'getResponse', taskUUID: job.taskUUID });
    if (calls.length === 2) return Response.json({ data: [{ taskUUID: job.taskUUID, status: 'processing' }] });
    return success(job.taskUUID);
  });
  assert.ok(await finishImage(source, job) === 'data:image/png;base64,' + png);
  assert.equal(calls.length, 3);
});

test('only a matching processing job gets eight minutes, measured from a single submission', async t => {
  const source = 'data:image/png;base64,' + image('1024x1024');
  const png = image('4096x4096');
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(require('node:timers/promises'), 'setTimeout', async ms => {
    now += ms;
    assert.ok(now <= 480_000);
  });
  let mode;
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    if (url === cdn) return pngResponse(init, png);
    const [body] = JSON.parse(init.body);
    calls.push([now, body.taskType, body.taskUUID]);
    if (body.taskType === 'upscale') return Response.json({ data: [{ taskUUID: body.taskUUID }] });
    if (mode === 'unconfirmed') return new Response('busy', { status: 503, headers: { 'Retry-After': '35' } });
    if (mode === 'slow' && now > 300_000) return success(body.taskUUID);
    return Response.json({ data: [{ taskUUID: body.taskUUID, status: 'processing' }] });
  });
  for (mode of ['slow', 'pending', 'unconfirmed']) {
    const job = { tier: '4K', key: first, taskUUID: randomUUID() };
    calls.length = 0;
    now = 0;
    const result = finishImage(source, job);
    if (mode === 'slow') {
      assert.ok(await result === 'data:image/png;base64,' + png);
      assert.ok(now > 300_000 && now < 480_000);
    } else if (mode === 'pending') {
      await assert.rejects(result, /Runware processing timed out/);
      assert.equal(now, 480_000);
    } else {
      await assert.rejects(result, /HTTP 503/);
      assert.equal(now, 200_000);
      assert.equal(calls[2][0] - calls[1][0], 35_000);
    }
    assert.deepEqual(calls[0], [0, 'upscale', job.taskUUID]);
    assert.ok(calls.slice(1).every(([,type,id]) => type === 'getResponse' && id === job.taskUUID));
  }
});

test('two waiting upscales leave local PNG processing available', async t => {
  const source = 'data:image/png;base64,' + image('1024x1024');
  const png = image('2048x2048');
  let release, ready;
  const bothWaiting = new Promise(resolve => { ready = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  let waiting = 0;
  t.mock.method(require('node:timers/promises'), 'setTimeout', async () => {
    if (++waiting === 2) ready();
    await blocked;
  });
  t.mock.method(global, 'fetch', async (url, init) => {
    if (url === cdn) return pngResponse(init, png);
    const [body] = JSON.parse(init.body);
    return body.taskType === 'getResponse' ? success(body.taskUUID)
      : Response.json({ data: [{ taskUUID: body.taskUUID, status: 'processing' }] });
  });
  const pending = Promise.all([1, 2].map(() => finishImage(source, { tier: '2K', key: first, taskUUID: randomUUID() })));
  try {
    await bothWaiting;
    const result = await Promise.race([finishImage(source), new Promise(resolve => setImmediate(resolve))]);
    assert.ok(result === source);
  } finally {
    release();
    await pending;
  }
});

test('504 failedTaskTimeout and network ambiguity recover by UUID without a second paid submission', async t => {
  const source = 'data:image/png;base64,' + image('1024x1024');
  const png = image('2048x2048');
  const calls = new Map();
  t.mock.method(global, 'fetch', async (url, init) => {
    if (url === cdn) return pngResponse(init, png);
    const [body] = JSON.parse(init.body);
    const state = calls.get(body.taskUUID);
    state.calls.push(body.taskType);
    if (state.calls.length === 1) {
      if (state.network) throw new TypeError('socket closed');
      return Response.json({ errors: [{ code: 'failedTaskTimeout', status: 'error', taskUUID: body.taskUUID }] }, { status: 504 });
    }
    assert.equal(body.taskType, 'getResponse');
    if (state.calls.length === 2) return state.network
      ? Response.json({ errors: [{ code: 'taskNotFound' }] }, { status: 404 })
      : new Response('gateway timeout', { status: 504 });
    return success(body.taskUUID);
  });
  await Promise.all([true, false].map(async network => {
    const taskUUID = randomUUID();
    calls.set(taskUUID, { network, calls: [] });
    const result = await finishImage(source, { tier: '2K', key: first, taskUUID });
    assert.ok(result === 'data:image/png;base64,' + png);
    assert.deepEqual(calls.get(taskUUID).calls, ['upscale', 'getResponse', 'getResponse']);
  }));
});

test('mismatched tasks, unsafe result URLs, corrupt PNG and terminal errors fail closed', async t => {
  const png = image('1024x1024');
  const source = 'data:image/png;base64,' + png;
  const job = { tier: '2K', key: first, taskUUID: randomUUID() };
  const send = t.mock.method(global, 'fetch', async () => success(randomUUID()));
  await assert.rejects(finishImage(source, job));
  for (const url of ['https://im.runware.ai.invalid/x', 'https://test@im.runware.ai/x', 'http://im.runware.ai/x']) {
    send.mock.mockImplementation(async () => success(job.taskUUID, url));
    await assert.rejects(finishImage(source, job), /Invalid PNG/);
  }
  for (const result of [png, image('2048x2048', 'mjpeg')]) {
    send.mock.mockImplementation(async (url, init) => url === cdn ? pngResponse(init, result) : success(job.taskUUID));
    await assert.rejects(finishImage(source, job), /Invalid PNG/);
  }
  send.mock.mockImplementation(async () => Response.json({ errors: [{ message: first }] }, { status: 503 }));
  await assert.rejects(finishImage(source, job), e => e.message.includes('503') && !e.message.includes(first));
  send.mock.mockImplementation(async () => new Response('denied', { status: 401 }));
  await assert.rejects(finishImage(source, job), /HTTP 401/);
  assert.equal(send.mock.callCount(), 10);
});

test('one admitted task, one native call, one failed upscale and one full refund on a replay', async t => {
  const auth = login(t);
  const { modelId } = await channel('meta', 'muse-image-2.0');
  const { createUser } = require('../lib/db/user-writes');
  const { getUserById } = require('../lib/db/user-session');
  const { getGenerationStatus } = require('../lib/db/generation-lookup-reads');
  const { POST } = require('../app/api/generate/image/route');
  const user = await createUser(randomUUID() + '@test.invalid', randomUUID(), 'Test', 'user', 30);
  auth.mock.mockImplementation(async () => ({ user: { id: user.id, role: 'user' } }));
  const png = image('1024x1024');
  let reserved;
  const mock = t.mock.method(global, 'fetch', async (url, init) => {
    if (url !== 'https://api.runware.ai/v1') return Response.json({ data: [{ b64_json: png }] });
    const [body] = JSON.parse(init.body);
    if (body.taskType === 'upscale') {
      reserved = body.taskUUID;
      return Response.json({ data: [{ taskUUID: reserved }] });
    }
    return Response.json({ errors: [{ code: 'failedTaskTimeout', status: 'error', taskUUID: reserved }] }, { status: 504 });
  });
  const store = t.mock.method(require('../lib/media-storage'), 'saveMediaAsync', async () => assert.fail());
  const fields = { modelId, clientRequestId: randomUUID(), imageSize: '2K', prompt: 'fixture' };
  const response = await POST(request(fields));
  assert.equal(response.status, 200);
  const { data: { id } } = await response.json();
  for (let i = 0; i < 100 && (await getGenerationStatus(id)).status !== 'failed'; i++) await wait(30);
  assert.equal((await getGenerationStatus(id)).status, 'failed');
  assert.equal((await POST(request(fields))).status, 200);
  assert.equal((await POST(request({ ...fields, imageSize: '4K' }))).status, 409);
  assert.equal((await getUserById(user.id)).balance, 30);
  assert.equal(mock.mock.callCount(), 3);
  const [rows] = await getAdapter().execute('SELECT params, error_message FROM generations WHERE id = ?', [id]);
  assert.equal(JSON.parse(rows[0].params).upscaleTaskUUID, reserved);
  assert.match(rows[0].error_message, /failedTaskTimeout/);
  assert.equal(store.mock.callCount(), 0);
});

test('V1 returns final PNG bytes and stores them once, with no intermediate or API credential in history', async t => {
  login(t);
  const { modelId } = await channel('openai-compatible', 'gpt-image-2.6');
  const { submitImage } = require('../lib/v1-images');
  const token = randomUUID();
  process.env.V1_API_KEY = token;
  t.after(() => { delete process.env.V1_API_KEY; });
  t.mock.method(require('../lib/v1-media'), 'serviceModels', async () => [{ kind: 'image', id: modelId }]);
  const native = image('1024x1024');
  const png = image('4096x4096');
  const mock = t.mock.method(global, 'fetch', async (url, init) => {
    if (url === cdn) return pngResponse(init, png);
    if (url !== 'https://api.runware.ai/v1') return Response.json({ data: [{ b64_json: native }] });
    const [task] = JSON.parse(init.body);
    assert.equal(task.outputFormat, 'PNG');
    assert.equal(task.upscaleFactor, 4);
    return success(task.taskUUID);
  });
  const storage = t.mock.method(require('../lib/media-storage'), 'saveMediaAsync', async (id, url) => {
    assert.ok(url === 'data:image/png;base64,' + png);
    return 'file:' + id + '.png';
  });
  const response = await submitImage(new Request(api + '/images/generations', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelId, image_size: '4K', prompt: 'fixture', response_format: 'b64_json' }),
  }), false);
  assert.equal(response.status, 200);
  assert.ok((await response.json()).data[0].b64_json === png);
  assert.equal(mock.mock.callCount(), 3);
  assert.equal(storage.mock.callCount(), 1);
  const id = storage.mock.calls[0].arguments[0];
  const [rows] = await getAdapter().execute('SELECT params, result_url, status FROM generations WHERE id = ?', [id]);
  assert.equal(rows[0].result_url, 'file:' + id + '.png');
  assert.equal(rows[0].status, 'completed');
  assert.equal(JSON.parse(rows[0].params).imageSize, '4K');
  assert.equal(JSON.parse(rows[0].params).upscaleTaskUUID, JSON.parse(mock.mock.calls[1].arguments[1].body)[0].taskUUID);
  assert.ok(!rows[0].params.includes(cdn));
  assert.ok(!rows[0].params.includes(first) && !rows[0].params.includes(native));
});
