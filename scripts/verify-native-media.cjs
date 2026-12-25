// Run with node --test scripts/verify-native-media.cjs. No provider credentials required.
require('./load-typescript.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
process.env.DB_TYPE = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.ADMIN_EMAIL = 'verify@example.test';
process.env.ADMIN_PASSWORD = randomUUID();

const { cache, withCache } = require('../lib/cache');
const { ensureDatabase } = require('../lib/db/ready');
const { getAdapter } = require('../lib/db/connection');
const { saveGeneration } = require('../lib/db/generation-writes');
const { getGenerationStatus } = require('../lib/db/generation-lookup-reads');
const { updateGeneration, updateGenerationProgress, failOrCancelGeneration } = require('../lib/db/generation-mutations');
const { generateImage } = require('../lib/image-generator');
const { generateNativeVideo, resolveVideoOptions } = require('../lib/sora');
const { listProviderModels } = require('../lib/native-api');
const { apiBase, imageDefaults, videoDefaults, supportsProvider } = require('../lib/media-providers');
const { resolveImageStorageConfig } = require('../lib/db/system-config-image-storage');
const { byteRange } = require('../lib/media-stream');

test('video selection preserves order and enforces clip limits independently of output duration', async () => {
  const { videoReferenceLimits, referenceError } = require('../lib/video-references');
  const { clipDurationError, encodeVideoTrims } = require('../lib/video-trim');
  const { parseVideoTrims, videoSubmission, VideoInputError } = require('../lib/video-upload');
  const h3 = videoReferenceLimits('minimax', 'MiniMax-H3');
  const muse = videoReferenceLimits('meta', 'muse-video-2.0');
  const other = videoReferenceLimits('gemini', 'gemini-omni-1.2-flash');
  const trim = { startMs: 15200, durationMs: 10000 };
  const clips = [{ seconds: 5 }, { seconds: 30, trim }];
  const encoded = encodeVideoTrims(clips);
  assert.deepEqual(parseVideoTrims(encoded, 2, h3), [null, trim]);
  assert.equal(encodeVideoTrims([clips[0]]), undefined);
  assert.equal(clipDurationError(h3, clips), undefined);
  assert.equal(clipDurationError(h3, [{ seconds: 15.05 }]), undefined);
  assert.ok(clipDurationError(h3, [{ seconds: 30 }]));
  assert.ok(clipDurationError(other, clips));
  assert.ok(clipDurationError(muse, [{ seconds: 10, trim: { startMs: 0, durationMs: 3000 } }]));
  assert.equal(clipDurationError(muse, [{ seconds: 30 }]), undefined);
  assert.equal(referenceError(h3, 0, [50, 215, 95].map(n => n / 24), 5), undefined);
  assert.equal(referenceError(muse, 0, [97, 433, 190].map(n => n / 24), 5), undefined);
  assert.ok(referenceError(muse, 0, [4, 26.001], 5));
  for (const item of [
    {}, { ...trim, startMs: -1 }, { ...trim, startMs: 1.1 }, { ...trim, durationMs: '3000' },
    { ...trim, durationMs: 15001 }, { ...trim, durationMs: 1999 }, { ...trim, endMs: 7000 },
  ]) assert.throws(() => parseVideoTrims(JSON.stringify([item]), 1, h3), VideoInputError);
  for (const [data, n, limits] of [
    [encoded, 1, h3], [encoded, 2, other], [JSON.stringify([trim, trim]), 2, h3],
    [null, 0, h3], ['{}', 1, h3], ['[', 1, muse], ['[]', 0, h3], ['x'.repeat(1025), 1, h3],
  ]) assert.throws(() => parseVideoTrims(data, n, limits), VideoInputError);
  const form = new FormData();
  form.append('referenceVideoTrims', encoded);
  form.append('referenceVideoTrims', encoded);
  await assert.rejects(videoSubmission(new Request('https://app.invalid', { method: 'POST', body: form })), VideoInputError);
});

test('site copy uses SanHub defaults and preserves custom branding', () => {
  const { DEFAULT_SITE_NAME, DEFAULT_COPYRIGHT, DEFAULT_SITE_DESCRIPTION, resolveSiteCopy } = require('../lib/site-copy');
  assert.equal(DEFAULT_SITE_NAME, 'SanHub');
  assert.equal(resolveSiteCopy(' SANHUB ', DEFAULT_SITE_NAME), 'SanHub');
  assert.equal(resolveSiteCopy('Copyright © 2025 SANHUB', DEFAULT_COPYRIGHT), DEFAULT_COPYRIGHT);
  assert.equal(resolveSiteCopy(DEFAULT_SITE_DESCRIPTION.replace('SanHub', 'SANHUB'), DEFAULT_SITE_DESCRIPTION), DEFAULT_SITE_DESCRIPTION);
  assert.equal(resolveSiteCopy('My Studio', DEFAULT_SITE_NAME), 'My Studio');
  assert.equal(resolveSiteCopy('SANHUB', 'A custom title'), 'SANHUB');
});

const address = 'https://mock.invalid/prefix';
const cloud = address + '/v1/projects/test/locations/global';
const reference = { mimeType: 'image/png', data: 'data:image/png;base64,YQ==' };
function config(type, apiModel, kind = 'image') {
  const settings = kind === 'image' ? imageDefaults(type, apiModel) : videoDefaults(type, apiModel);
  return {
    channel: { id: randomUUID(), enabled: true, type, apiKey: 'unused', baseUrl: 'https://unused.invalid' },
    model: { id: randomUUID(), apiModel, enabled: true, ...settings },
    effectiveApiKey: 'fixture', effectiveBaseUrl: type === 'vertex' ? cloud : address,
  };
}
function fixture(t, ...responses) {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ url, headers, body });
    const response = responses.shift();
    assert.ok(response, 'unexpected provider call');
    return response instanceof Response ? response : Response.json(response);
  });
  return calls;
}

test('native provider selection is explicit and preserves the configured address', () => {
  assert.equal(apiBase('meta', address + '/v1/'), address + '/v1');
  assert.equal(apiBase('gemini', address), address + '/v1beta');
  assert.throws(() => apiBase('meta', address + '?key=missing'));
  assert.throws(() => apiBase('openai-video', 'https://api.openai.com/v1'));
  assert.throws(() => apiBase('vertex', address));
  for (const type of ['flow2api', 'grok2api', 'apexerapi', 'openai-chat', 'sora']) {
    assert.equal(supportsProvider(type, 'video'), false);
    assert.equal(supportsProvider(type, 'image'), false);
  }
});

test('catalog pagination, exact IDs, header-only auth and no dropped unclassified models', async t => {
  const calls = fixture(t,
    { models: [{ name: 'models/gemini-nano-banana-3' }], nextPageToken: 'a+b' },
    { models: [{ name: 'models/unknown' }, { name: 'models/gemini-nano-banana-3' }] },
    { publisherModels: [{ name: 'publishers/google/models/veo-3.1-generate-001' }] },
    { data: [{ id: 'muse-image-2.0' }, { id: 'muse-video-2.0' }] });
  const list = (type, baseUrl) => listProviderModels({ id: type, type, baseUrl, apiKey: 'fixture' }, 'image');
  assert.deepEqual(await list('gemini', address), ['gemini-nano-banana-3', 'unknown']);
  assert.match(calls[1].url, /pageToken=a%2Bb/);
  assert.equal(calls[0].headers.get('x-goog-api-key'), 'fixture');
  assert.equal(calls[0].headers.has('authorization'), false);
  assert.deepEqual(await list('vertex', cloud), ['veo-3.1-generate-001']);
  assert.match(calls[2].url, /v1beta1\/publishers\/google\/models/);
  assert.deepEqual(await list('meta', address), ['muse-image-2.0', 'muse-video-2.0']);
  assert.equal(calls[3].headers.get('authorization'), 'Bearer fixture');
  assert.ok(calls.every(call => !call.url.includes('fixture')));
});

test('OpenAI multipart edits, Meta JSON edits, xAI, Gitee, Google Cloud and Gemini', async t => {
  const image = { data: [{ b64_json: 'YQ==' }] };
  const calls = fixture(t, image, image, image, image, image,
    { candidates: [{ content: { parts: [{ inlineData: { data: 'YQ==', mimeType: 'image/png' } }] } }] },
    { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'image', data: 'YQ==', mime_type: 'image/png' }] }] });
  async function generate(type, model, edit = false) {
    const cfg = config(type, model);
    const output = await generateImage({ modelId: cfg.model.id, prompt: 'test', aspectRatio: '1:1',
      images: edit ? [reference] : [], imageSize: '2K' }, cfg);
    assert.match(output.url, /^data:image/);
  }
  await generate('openai-compatible', 'gpt-image-2.6-flare');
  assert.deepEqual(calls[0].body, { model: 'gpt-image-2.6-flare', prompt: 'test', size: '1024x1024', n: 1 });
  await generate('openai-compatible', 'gpt-image-2.6-sunburst', true);
  assert.equal(await calls[1].body.get('image').text(), 'a');
  assert.equal(calls[1].url, address + '/v1/images/edits');
  await generate('meta', 'muse-image-2.0', true);
  assert.deepEqual(calls[2].body.images, [{ image_url: reference.data }]);
  await generate('xai', 'grok-imagine-image-2.0', true);
  assert.equal(calls[3].body.image.url, reference.data);
  await generate('gitee', 'z-image-turbo');
  assert.equal(calls[4].body.model, 'z-image-turbo');
  await generate('vertex', 'gemini-nano-banana-3', true);
  assert.equal(calls[5].url, cloud + '/publishers/google/models/gemini-nano-banana-3:generateContent');
  assert.deepEqual(calls[5].body.generationConfig.imageConfig, { aspectRatio: '1:1', imageSize: '2K' });
  await generate('gemini', 'gemini-nano-banana-3');
  assert.equal(calls[6].url, address + '/v1beta/interactions');
  assert.equal(calls[6].headers.get('x-goog-api-key'), 'fixture');
});

test('Meta MP4, xAI polling, Google Omni, Cloud Veo and custom Videos', async t => {
  const calls = fixture(t, { id: 'movie', status: 'completed' }, new Response('mp4'),
    { request_id: 'x' }, { status: 'done', video: { url: 'https://cdn.invalid/movie.mp4' } },
    { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', data: 'YQ==', mime_type: 'video/mp4' }] }] },
    { name: 'operation' }, { done: true, response: { videos: [{ bytesBase64Encoded: 'YQ==' }] } },
    { id: 'clip', status: 'completed' }, new Response('mp4'));
  function generate(type, model) {
    const cfg = config(type, model, 'video');
    return generateNativeVideo({ prompt: 'test', files: [reference], duration: '8s', aspectRatio: '9:16' }, undefined, cfg);
  }
  const meta = await generate('meta', 'muse-video-2.0');
  assert.equal(await meta.content.text(), 'mp4');
  assert.equal(calls[1].url, address + '/v1/videos/movie/content');
  assert.deepEqual(calls[0].body, { model: 'muse-video-2.0', prompt: 'test', ratio: '9:16',
    duration: 8, reference_images: [{ image_url: reference.data }] });
  assert.equal((await generate('xai', 'grok-imagine-video-1.5')).url, 'https://cdn.invalid/movie.mp4');
  assert.equal(calls[2].url, address + '/v1/videos/generations');
  await generate('gemini', 'gemini-omni-1.2-flash');
  assert.equal(calls[4].body.response_format.duration, '8s');
  await generate('vertex', 'veo-3.1-generate-001');
  assert.match(calls[5].url, /:predictLongRunning$/);
  assert.deepEqual(calls[6].body, { operationName: 'operation' });
  await generate('openai-video', 'custom');
  assert.equal(calls[7].body.get('size'), '720x1280');
  assert.throws(() => resolveVideoOptions(config('meta', 'muse-video-2.0', 'video'), { duration: '1s' }));
});

test('submission failures include safe context and never replay billable requests', async t => {
  const calls = fixture(t, Response.json({
    error: { message: 'Bad input size 12x12 for fixture', code: 'bad_size' },
    prompt: 'do not echo this', debug: 'fixture', api_key: 'discard-me',
  }, { status: 502, headers: { 'x-request-id': 'req_123' } }));
  await assert.rejects(generateImage({ modelId: 'm', prompt: 'do not echo this' }, config('meta', 'muse-image-2.0')),
    { message: 'Meta · 图片 · 提交生成 · HTTP 502\nBad input size 12x12 for [redacted]\n错误码 bad_size\n请求编号 req_123' });
  assert.equal(calls.length, 1);
});

test('temporary video status and content errors do not replay submission', async t => {
  const { nativeApi } = require('../lib/native-api');
  const error = () => Response.json({ detail: 'No video available yet' }, { status: 502 });
  const calls = fixture(t, error(), error(), error(), error(), error(), error());
  const api = nativeApi({ type: 'meta', id: 'test', baseUrl: address, apiKey: 'fixture' }, 'video');
  const uri = api.base + '/videos/private-id';
  await assert.rejects(api.json(uri), { message: 'Meta · 视频 · 查询进度 · HTTP 502\nNo video available yet' });
  await assert.rejects(api.send(uri + '/content'), { message: 'Meta · 视频 · 下载成品 · HTTP 502\nNo video available yet' });
  assert.equal(calls.length, 6);
  assert.ok(calls.every(c => !c.body));
});

test('provider-level failure on HTTP 200 includes the nested code, reason and trace', async t => {
  const cfg = config('meta', 'muse-video-2.0', 'video');
  const calls = fixture(t, { status: 'failed', error: { message: 'Frame rate must be 24', code: 20, fbtrace_id: 'trace-a' } });
  await assert.rejects(generateNativeVideo({ prompt: 'example', duration: '4s', aspectRatio: '16:9' }, undefined, cfg),
    { message: 'Meta · 视频 · 提交生成 · HTTP 200\nFrame rate must be 24\n错误码 20\n请求编号 trace-a' });
  assert.equal(calls.length, 1);
});

test('gateway errors do not expose credentials, HTML, large bodies, URLs or user inputs', async t => {
  const { nativeApi } = require('../lib/native-api');
  const api = nativeApi({ type: 'meta', id: 'test', baseUrl: address, apiKey: 'fixture' }, 'image', 'private text');
  const calls = fixture(t,
    new Response('fixture secret', {status: 503}),
    new Response('<html>Private server error</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
    new Response('hidden'.repeat(3000), { status: 502 }),
    Response.json({ detail: 'Authorization: Bearer abc123' }, {status: 400, headers: {'x-request-id':'fixture'}}),
    Response.json({ message: 'Failed for private text https://private.test/?signature=abc user@example.test data:image/jpeg;base64,abc' }, {status: 400}),
    new Response('Bad Gateway', {status: 502}));
  for (let i = 0; i < 4; i++) {
    await assert.rejects(api.json(api.base + '/images/generations', {}), /提交生成 · HTTP \d{3}\n上游未返回可展示的错误详情$/);
  }
  await assert.rejects(api.json(api.base + '/images/generations', {}),
    { message: 'Meta · 图片 · 提交生成 · HTTP 400\nFailed for [redacted] [redacted] [redacted] [redacted]' });
  await assert.rejects(api.json(api.base + '/images/generations', {}), /HTTP 502\nBad Gateway$/);
  assert.equal(calls.length, 6);
});

test('stored, logged and service video errors agree without serializing the original exception', async t => {
  const { generationFailure, ProviderError } = require('../lib/provider-error');
  const { videoStatus } = require('../lib/v1-media');
  const lines = [];
  t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')));
  const error = new ProviderError({provider:'meta',kind:'video',stage:'status',secrets:['fixture']},
    'failed',new Response(null,{status:502}),{message:'Gateway timeout for fixture'});
  const message = generationFailure('local-job', 'video', error);
  assert.equal(message, 'Meta · 视频 · 查询进度 · HTTP 502\nGateway timeout for [redacted]');
  const reply = videoStatus({id:'local-job',params:{},status:'failed',errorMessage:message,createdAt:0});
  assert.equal(reply.error.message, message);
  assert.match(lines[0], /local-job/);
  assert.match(lines[0], /HTTP 502/);
  assert.doesNotMatch(lines[0], /fixture/);
  assert.equal(generationFailure('other-job', 'video', new Error('SQL password')), 'Video generation failed');
  assert.doesNotMatch(lines[1], /password/);
});

test('network exceptions preserve the failed stage and a bounded transport code', async t => {
  const { nativeApi } = require('../lib/native-api');
  t.mock.method(global, 'fetch', async () => {
    throw new TypeError('fetch failed at private endpoint', {cause: {code: 'ECONNRESET'}});
  });
  const api = nativeApi({ type: 'meta', id: 'test', baseUrl: address, apiKey: 'fixture' }, 'video');
  await assert.rejects(api.json(api.base + '/videos', {}),
    {message:'Meta · 视频 · 提交生成\n无法连接上游服务\n错误码 ECONNRESET'});
});

test('in-flight reads cannot resurrect an invalidated cache entry', async () => {
  let release;
  const key = 'user_generations:a:image:1';
  const slow = withCache(key, 60, () => new Promise(resolve => { release = resolve; }));
  cache.deleteByPrefix('user_generations:a:');
  await withCache(key, 60, async () => 'new');
  release('stale');
  await slow;
  assert.equal(cache.get(key), 'new');
  cache.deleteByPrefix('user_generations:');
  assert.equal(cache.get(key), null);
});

test('strict provider capability and endpoint validation before dispatch', async () => {
  const { modelBase } = require('../lib/media-providers');
  const { validReference } = require('../lib/media-input');
  assert.throws(() => modelBase('meta', 'image', address, 'muse-spark'));
  assert.throws(() => modelBase('meta', 'video', address, 'muse-image-1.0'));
  assert.throws(() => modelBase('vertex', 'image', cloud.replace('global', 'us-east1'), 'gemini-nano-banana-3'));
  assert.throws(() => modelBase('gemini', 'video', address, 'veo-3.1-generate-001'));
  assert.throws(() => apiBase('meta', 'https://user:password@mock.invalid'));
  const disabled = config('meta', 'muse-image-2.0');
  disabled.channel.enabled = false;
  await assert.rejects(generateImage({ modelId: disabled.model.id, prompt: 'test' }, disabled), /unavailable/);
  assert.equal(validReference(reference), true);
  assert.equal(validReference({ ...reference, data: 'file:untrusted.png' }), false);
  assert.equal(validReference({ ...reference, mimeType: 'text/html' }), false);
  assert.equal(validReference({ ...reference, data: 'A'.repeat(14 * 1024 * 1024) }), false);
});

test('ModelScope uses a single credential for creation and task polling', async t => {
  const calls = fixture(t, { task_id: 'test-task' }, {
    task_status: 'SUCCEED', output_images: ['https://cdn.invalid/example.png'],
  });
  const cfg = config('modelscope', 'Qwen/Qwen-Image');
  cfg.effectiveApiKey = 'first,second';
  const image = await generateImage({ modelId: cfg.model.id, prompt: 'test', aspectRatio: '1:1' }, cfg);
  assert.equal(image.url, 'https://cdn.invalid/example.png');
  assert.equal(calls[0].url, address + '/v1/images/generations');
  assert.equal(calls[0].headers.get('x-modelscope-async-mode'), 'true');
  assert.equal(calls[1].url, address + '/v1/tasks/test-task');
  assert.equal(calls[1].headers.get('x-modelscope-task-type'), 'image_generation');
  assert.ok(calls.every(c => c.headers.get('authorization') === 'Bearer first'));
});

test('discovery combines all configured keys and rejects a pagination cycle', async t => {
  const calls = fixture(t, { data:[{id:'one'}] }, { data:[{id:'two'},{id:'one'}] },
    { models:[], nextPageToken:'repeat' }, { models:[], nextPageToken:'repeat' });
  const connection = { id: randomUUID(), type:'meta', baseUrl:address, apiKey:'one,two,one' };
  assert.deepEqual(await listProviderModels(connection,'image'), ['one','two']);
  assert.deepEqual(calls.map(c=>c.headers.get('authorization')), ['Bearer one','Bearer two']);
  await assert.rejects(listProviderModels({...connection, type:'gemini', apiKey:'one'},'image'), /pagination/);
});

test('MySQL transaction uses one connection, commits or rolls back and always releases', async t => {
  const { MySQLAdapter } = require('../lib/db-adapter-mysql');
  const events = [];
  const connection = {
    beginTransaction: async () => events.push('begin'),
    execute: async sql => { events.push(sql); return [{ affectedRows: sql === 'empty' ? 0 : 1 }]; },
    commit: async () => events.push('commit'),
    rollback: async () => events.push('rollback'),
    release: () => events.push('release'),
  };
  t.mock.method(require('mysql2/promise'), 'createPool', () => ({
    getConnection: async () => { events.push('acquire'); return connection; },
  }));
  const adapter = new MySQLAdapter();
  const step = sql => ({sql, params:[], requireChange:'conflict'});
  assert.deepEqual(await adapter.writeAtomically([step('debit'),step('insert')]), [1,1]);
  await assert.rejects(adapter.writeAtomically([step('credit'),step('empty')]), /conflict/);
  assert.deepEqual(events, ['acquire','begin','debit','insert','commit','release',
    'acquire','begin','credit','empty','rollback','release']);
});

test('SQLite imports deduplicate atomically, honor model overrides and invalidate disabled entries', async () => {
  const { createImageChannel, importImageModels, updateImageChannel, getImageModelsByChannel, updateImageModel } =
    require('../lib/db/image-channels');
  const { importVideoModels, createVideoChannel } = require('../lib/db/video-channels');
  const { getImageModelWithChannel } = require('../lib/db/image-catalog-runtime');
  const { getSafeImageModels } = require('../lib/db/image-catalog');
  const { getSafeVideoModels } = require('../lib/db/video-catalog');
  const settings = { name:'local', type:'meta', baseUrl:address, apiKey:'channel', enabled:true };
  const image = await createImageChannel(settings);
  const video = await createVideoChannel(settings);
  const input = { name:'example', channelId:image.id, apiModel:'muse-image-2.0',
    description:'', sortOrder:1, enabled:true, ...imageDefaults('meta','muse-image-2.0') };
  await assert.rejects(importImageModels([input,{...input, name:null, apiModel:'muse-image-1.0'}]), /NOT NULL/);
  assert.equal((await getImageModelsByChannel(image.id)).length,0);
  assert.equal(await importImageModels([input,input]),1);
  assert.equal(await importImageModels([input]),0);
  const [model] = await getImageModelsByChannel(image.id);
  assert.equal((await getImageModelWithChannel(model.id)).effectiveApiKey,'channel');
  await updateImageModel(model.id,{ baseUrl:address+'/other', apiKey:'model' });
  const full = await getImageModelWithChannel(model.id);
  assert.equal(full.effectiveApiKey,'model');
  assert.equal(full.effectiveBaseUrl,address+'/other');
  const [safe] = await getSafeImageModels(true);
  assert.equal(safe.apiModel,input.apiModel);
  assert.ok(!('apiKey' in safe) && !('baseUrl' in safe));
  await updateImageChannel(image.id,{enabled:false});
  assert.equal((await getSafeImageModels(true)).length,0);
  const clip = {...input, channelId:video.id, apiModel:'muse-video-2.0', ...videoDefaults('meta','muse-video-2.0')};
  assert.equal(await importVideoModels([clip,clip]),1);
  assert.equal((await getSafeVideoModels(true)).length,1);
});

test('SQLite duplicate admission and terminal-only deletion preserve ownership and active references', async () => {
  const { admitGeneration } = require('../lib/db/generation-client-request');
  const { deleteGenerations, deleteAllUserGenerations } = require('../lib/db/generation-deletes');
  const { putGenerationReferenceAsset, getGenerationReferenceAsset } = require('../lib/db/generation-reference-assets');
  const db = getAdapter();
  const userId = randomUUID();
  await db.execute('INSERT INTO users (id,email,password,name,balance,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    [userId,userId+'@example.test','none','test',30,0,0]);
  const request = { userId, type:'gemini-image', params:{modelId:randomUUID(),clientRequestId:randomUUID()},
    status:'pending', cost:10, prompt:'test', balancePrecharged:true, resultUrl:'' };
  const attempts = await Promise.all(Array.from({length:8},()=>admitGeneration(request)));
  assert.equal(attempts.filter(r=>r.created).length,1);
  const ids = new Set(attempts.map(r=>r.generation.id));
  assert.equal(ids.size,1);
  await assert.rejects(admitGeneration({...request,prompt:'different'}),/Request ID already used/);
  const active = attempts[0].generation.id;
  const done = (await admitGeneration({...request,type:'sora-video'})).generation.id;
  assert.notEqual(active,done);
  assert.equal((await db.execute('SELECT balance FROM users WHERE id = ?', [userId]))[0][0].balance,10);
  await updateGeneration(done, {status:'completed'},userId);
  const other = await saveGeneration({...request,userId:randomUUID(),status:'completed',balancePrecharged:false});
  for (const id of [active,done,other.id]) await putGenerationReferenceAsset(id,0,'image/png',Buffer.from('fixture'));
  assert.equal(await deleteGenerations([active,done,other.id],userId),1);
  assert.equal(await getGenerationReferenceAsset(done,0),null);
  assert.ok(await getGenerationReferenceAsset(active,0));
  assert.ok(await getGenerationReferenceAsset(other.id,0));
  assert.equal(await deleteAllUserGenerations(userId),0);
  assert.ok(await getGenerationStatus(active));
});

test('history search and sort cover unloaded pages, isolate accounts and keep the default cache separate', async () => {
  await ensureDatabase();
  const { getUserGenerations } = require('../lib/db/generation-list-reads');
  const userId = randomUUID();
  const create = (prompt, owner = userId) => saveGeneration({
    userId: owner, prompt, type: 'gemini-image', cost: 0, status: 'completed', resultUrl: 'file:test',
    params: { model: 'Demo', modelName: 'Fixture' }, balancePrecharged: false,
  }, false);
  const first = await create('Alpha %');
  await new Promise(resolve => setTimeout(resolve, 5));
  const last = await create('Beta');
  await create('Alpha %', randomUUID());
  const list = opts => getUserGenerations(userId, 1, 0, { status: 'completed', ...opts });
  assert.equal((await list({}))[0].id, last.id);
  assert.equal((await list({ oldest: true }))[0].id, first.id);
  assert.equal((await list({ query: 'ALPHA %' }))[0].id, first.id);
  assert.equal((await list({ query: 'fixture' }))[0].id, last.id);
  assert.equal((await list({ query: 'missing' })).length, 0);
  assert.equal((await list({}))[0].id, last.id);
});

test('one failed Meta submission records identical details for owner and admin and refunds once', async t => {
  const { runVideo } = require('../lib/video-task');
  const { getAllGenerations } = require('../lib/db/generations');
  const { getUserGenerations } = require('../lib/db/generation-list-reads');
  await ensureDatabase();
  const db = getAdapter();
  const userId = randomUUID();
  await db.execute('INSERT INTO users (id,email,password,name,balance,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    [userId, 'diagnostic@example.test', 'unused', 'Example', 100, 1, 1]);
  const generation = await saveGeneration({
    userId, type: 'sora-video', prompt: 'sample', params: {}, cost: 20,
    resultUrl: '', balancePrecharged: true, status: 'pending',
  }, true);
  const calls = fixture(t, Response.json({ error: { code: 'bad_gateway', message: 'Upstream timed out' } },
    { status: 502, headers: { 'x-request-id': 'example-42' } }));
  const log = t.mock.method(console, 'error', () => {});
  const cfg = config('meta', 'muse-video-2.0', 'video');
  await runVideo(generation, {prompt: 'sample', duration: '4s', aspectRatio: '16:9'}, cfg, address);
  const owner = await getGenerationStatus(generation.id);
  assert.equal(owner.status, 'failed');
  assert.match(owner.errorMessage, /提交生成 · HTTP 502\nUpstream timed out\n错误码 bad_gateway\n请求编号 example-42/);
  const admin = (await getAllGenerations({userId})).generations[0];
  assert.equal(admin.errorMessage, owner.errorMessage);
  assert.equal(admin.balanceRefunded, true);
  const feed = await getUserGenerations(userId, 10, 0, {status:'feed'});
  assert.equal(feed[0].errorMessage, owner.errorMessage);
  assert.equal(JSON.parse(log.mock.calls[0].arguments[1]).message, owner.errorMessage);
  assert.equal(await failOrCancelGeneration(generation.id, userId, 20, 'failed'), false);
  assert.equal((await db.execute('SELECT balance FROM users WHERE id=?', [userId]))[0][0].balance, 100);
  assert.equal(calls.length, 1);
});

test('SQLite: concurrent debit, rollback, monotonic progress, exactly one refund and daily limit', async () => {
  await ensureDatabase();
  const db = getAdapter();
  const userId = randomUUID();
  await db.execute("INSERT INTO users (id,email,password,name,balance,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
    [userId, userId + '@example.test', 'none', 'test', 100, 0, 0]);
  const balance = async () => (await db.execute('SELECT balance FROM users WHERE id = ?', [userId]))[0][0].balance;
  const create = (cost = 60) => saveGeneration({ userId, type: 'gemini-image', params: {}, prompt: 'test',
    resultUrl: '', status: 'pending', cost, balancePrecharged: true }, true);
  const results = await Promise.allSettled([create(), create()]);
  const successful = results.filter(r => r.status === 'fulfilled');
  assert.equal(successful.length, 1);
  assert.equal(await balance(), 40);
  const id = successful[0].value.id;
  assert.equal(await updateGeneration(id, { status: 'processing' }, userId), true);
  await updateGenerationProgress(id, 60);
  await updateGenerationProgress(id, 10);
  assert.equal((await getGenerationStatus(id)).params.progress, 60);
  assert.equal(await failOrCancelGeneration(id, userId, 70, 'failed'), false);
  const refunds = await Promise.all(['cancelled','failed'].map(status => failOrCancelGeneration(id, userId, 60, status)));
  assert.equal(refunds.filter(Boolean).length, 1);
  assert.equal(await balance(), 100);
  assert.equal(await updateGeneration(id, { status: 'completed' }, userId), false);
  await db.execute('UPDATE system_config SET daily_limit_image = 1 WHERE id = 1');
  cache.deleteByPrefix('system_config');
  const next = await create(10);
  assert.equal(await updateGeneration(next.id, { status: 'completed' }, userId), true);
  assert.equal(await failOrCancelGeneration(next.id, userId, 10, 'failed'), false);
  await assert.rejects(create(10), /Daily limit reached/);
  assert.equal(await balance(), 90);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM generations WHERE user_id = ?', [userId]))[0][0].n, 2);
  await db.close();
});

test('SQLite yields to timers under writer contention', async t => {
  const { SQLiteAdapter } = require('../lib/db-adapter-sqlite');
  const directory = path.join('artifacts', new Date().toISOString().slice(0,10).replaceAll('-',''), 'native-media');
  fs.mkdirSync(directory, { recursive: true });
  process.env.SQLITE_PATH = path.join(directory, randomUUID() + '.sqlite');
  const db = new SQLiteAdapter();
  await db.execute('CREATE TABLE test (id INT)');
  const owner = require('better-sqlite3')(process.env.SQLITE_PATH);
  t.after(async () => { owner.close(); await db.close(); });
  owner.exec('BEGIN IMMEDIATE');
  let fired = false;
  setTimeout(() => { fired = true; owner.exec('COMMIT'); }, 35);
  const start = performance.now();
  const [result] = await db.execute('INSERT INTO test VALUES (?)', [1]);
  assert.equal(result.affectedRows, 1);
  assert.ok(fired && performance.now() - start < 1000);
});

test('no default PicUI upload without credentials and video range validation', () => {
  assert.deepEqual(resolveImageStorageConfig({ picui_base_url: 'https://picui.cn/api/v1' }).buckets, []);
  assert.deepEqual(byteRange('bytes=99-', 100), { start:99, end:99 });
  assert.deepEqual(byteRange('bytes=-2', 100), { start:98, end:99 });
  assert.equal(byteRange('bytes=80-2', 100), false);
  assert.equal(byteRange('bytes=200-', 100), false);
});

test('video references follow the selected native protocol and preserve media order', async t => {
  const clip = { mimeType: 'video/mp4', data: 'Y2xpcA==' };
  const output = { status: 'completed', steps: [{ type: 'model_output',
    content: [{ type: 'video', data: 'YQ==', mime_type: 'video/mp4' }] }] };
  const calls = fixture(t, { id: 'job', status: 'completed' }, new Response('movie'), output, output,
    { request_id: 'edit' }, { status: 'done', video: { url: 'https://cdn.invalid/output.mp4' } });
  const generate = (type, model, files) => generateNativeVideo({
    prompt: 'test', duration: '8s', files, referenceVideos: [clip],
  }, undefined, config(type, model, 'video'));
  await generate('meta', 'muse-video-2.0', [reference, reference]);
  assert.deepEqual(calls[0].body.reference_videos, [{ video_url: 'data:video/mp4;base64,Y2xpcA==' }]);
  assert.equal(calls[0].body.reference_images.length, 2);
  for (const type of ['gemini', 'vertex']) {
    await generate(type, 'gemini-omni-1.2-flash', [reference]);
    const { body } = calls.at(-1);
    assert.deepEqual(body.input.map(part => part.type), ['image', 'video', 'text']);
    assert.deepEqual(body.input[1], { type: 'video', mime_type: 'video/mp4', data: clip.data });
    assert.equal(body.generation_config.video_config.task, 'reference_to_video');
  }
  await generate('xai', 'grok-imagine-video', []);
  assert.equal(calls[4].url, address + '/v1/videos/edits');
  assert.deepEqual(calls[4].body, {
    model: 'grok-imagine-video', prompt: 'test', video: { url: 'data:video/mp4;base64,Y2xpcA==' },
  });
  await assert.rejects(generate('xai', 'grok-imagine-video', [reference]), /Unsupported video references/);
  await assert.rejects(generate('openai-video', 'custom', []), /Unsupported video references/);
  await assert.rejects(generate('vertex', 'veo-3.1-generate-001', []), /Unsupported video references/);
  assert.equal(calls.length, 6);
});

test('video duration, tier, multipart limits and malformed media are checked before dispatch', async () => {
  const { videoReferenceLimits, referenceError, editTier } = require('../lib/video-references');
  const { videoSubmission, readVideo } = require('../lib/video-upload');
  const meta = videoReferenceLimits('meta', 'muse-video-2.0');
  assert.equal(referenceError(meta, 2, [4, 5], 2048), undefined);
  assert.match(referenceError(meta, 1, [20, 11], 2048), /Total/);
  assert.match(referenceError(meta, 0, [1], 0), /duration/);
  assert.match(referenceError(meta, 0, [10], meta.maxBytes + 1), /too large/);
  const google = videoReferenceLimits('vertex', 'gemini-omni-1.2-flash', '12s');
  assert.match(referenceError(google, 1, [2, 3], 256), /Too many/);
  assert.equal(editTier([{value:'10s'}, {value:'4s'}, {value:'8s'}], 7).value, '8s');
  assert.equal(editTier([{value:'4s'}], 6), undefined);
  const body = new FormData();
  body.append('referenceVideos', new Blob(['broken'], {type:'video/mp4'}), 'clip.mp4');
  body.append('files', new Blob(['a'], {type:'image/png'}), 'img.png');
  const upload = await videoSubmission(new Request(address, { method: 'POST', body }));
  assert.equal(upload.videos.length, 1);
  assert.deepEqual(upload.data.files, [reference]);
  await assert.rejects(readVideo(upload.videos[0], meta), /Invalid video/);
  await assert.rejects(videoSubmission(new Request(address, {
    method: 'POST', body: JSON.stringify({ referenceVideos: [] }),
  })), /multipart/);
});
