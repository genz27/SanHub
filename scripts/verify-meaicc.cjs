// node --test scripts/verify-meaicc.cjs. No external HTTP requests or credentials.
require('./load-typescript.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { NextRequest } = require('next/server');
process.env.DB_TYPE = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.ADMIN_EMAIL = 'seedance@example.test';
process.env.ADMIN_PASSWORD = randomUUID();

const { modelBase, modelKind, apiBase, supportsProvider, videoDefaults } = require('../lib/media-providers');
const { videoCatalogOptions } = require('../lib/db/video-catalog-parse');
const { listProviderModels } = require('../lib/native-api');
const { resolveVideoOptions, generateNativeVideo } = require('../lib/sora');
const storage = require('../lib/s3-cache');
const picui = require('../lib/picui');
const root = 'https://api.invalid/prefix';
const endpoint = root + '/v1/videos';
const model = 'sd-2-c1';
const prompt = 'synthetic landscape';
const cfg = {
  channel: { id: randomUUID(), type: 'meaicc', enabled: true },
  model: { id: 'local', apiModel: model, enabled: true, ...videoDefaults('meaicc', model) },
  effectiveBaseUrl: root, effectiveApiKey: 'fixture-key',
};
const created = { task_id: 'task-one', id: 'unrelated', status: 'RUNNING', object: '' };
const ready = { id: created.task_id, status: 'SUCCEEDED', object: 'https://cdn.invalid/output.mp4?expires=temporary' };
const generate = (fields = {}, progress, stored) =>
  generateNativeVideo({ prompt, model, ...fields }, progress, cfg, 'owner', stored);
const blob = (mimeType, bytes) => ({ mimeType, data: bytes.toString('base64') });
const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000020000000200802000000', 'hex');
const image = blob('image/png', png);
const wav = Buffer.alloc(16044);
wav.write('RIFF');
wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(16000, 40);
const audio = blob('audio/wav', wav);
function box(type, ...parts) {
  const bytes = Buffer.concat([Buffer.alloc(8), ...parts]);
  bytes.writeUInt32BE(bytes.length);
  bytes.write(type, 4);
  return bytes;
}
const header = Buffer.alloc(24);
header.writeUInt32BE(1000, 12);
header.writeUInt32BE(19000, 16);
const video = process.env.CLIP_FIXTURE ? require('node:fs').readFileSync(process.env.CLIP_FIXTURE) : Buffer.concat([
  box('ftyp', Buffer.from('isom')),
  box('moov', box('trak', box('mdia', box('mdhd', header), box('hdlr', Buffer.alloc(8), Buffer.from('vide'))))),
  box('mdat', Buffer.from('payload')),
]);
const clip = blob('video/mp4', video);
const movie = () => new Response(video, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': video.length } });

function upstream(t, ...responses) {
  const calls = [], delays = [];
  const timer = setTimeout;
  t.mock.method(global, 'setTimeout', (fn, ms, ...args) => {
    if (ms < 10_000) return timer(fn, ms, ...args);
    delays.push(ms);
    queueMicrotask(fn);
  });
  t.mock.method(require('node:dns/promises'), 'lookup', async host => {
    assert.equal(host, 'cdn.invalid');
    return [{ address: '93.184.216.34', family: 4 }];
  });
  t.mock.method(global, 'fetch', async (url, init) => {
    calls.push({ ...init, url: String(url), headers: new Headers(init.headers) });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    assert.ok(next, 'Unexpected HTTP request');
    return next instanceof Response ? next : Response.json(next);
  });
  return { calls, delays };
}

async function bucketFixture(t, failAt) {
  const bucket = {
    id: randomUUID(), provider: 's3-compatible', baseUrl: 'https://storage.invalid',
    bucketName: 'private', pathPrefix: '/user-space/', region: 'auto', forcePathStyle: true,
    apiKey: randomUUID(), secretKey: randomUUID(), enabled: true,
  };
  const client = await storage.getS3Client(bucket);
  const puts = [], deleted = [];
  t.mock.method(require('../lib/db/system-config-image-storage'), 'getImageStorageConfig',
    async () => ({ buckets: [bucket], defaultBucketId: bucket.id }));
  // Preserve the SDK's real GET presigning logic. Only the network transport is mocked.
  t.mock.method(client, 'send', async command => {
    const { Key, Body, ContentType } = command.input;
    if (command.constructor.name === 'DeleteObjectCommand') {
      deleted.push(Key);
      return {};
    }
    assert.equal(command.constructor.name, 'PutObjectCommand');
    const parts = [];
    for await (const part of Buffer.isBuffer(Body) ? [Body] : Body) parts.push(part);
    puts.push({ key: Key, type: ContentType, data: Buffer.concat(parts) });
    if (puts.length === failAt) throw new Error('secret fixture storage detail');
    return {};
  });
  return { bucket, puts, deleted };
}

test('Meaicc discovery reads every custom key and keeps the protocol and priced tiers separate', async t => {
  assert.equal(apiBase('meaicc', ''), 'https://api.meaicc.com/v1');
  assert.equal(modelBase('meaicc', 'video', root + '/v1/', model), root + '/v1');
  assert.equal(supportsProvider('meaicc', 'image'), false);
  assert.equal(modelKind(model), 'video');
  assert.throws(() => modelBase('openai-video', 'video', root, model));
  assert.throws(() => modelBase('meaicc', 'video', root, 'sd-2'));
  const { calls } = upstream(t, { data: [{ id: model }, { id: 'other' }] }, { data: [{ id: model }] });
  const channel = { ...cfg.channel, baseUrl: root, apiKey: 'one,two,one' };
  assert.deepEqual(await listProviderModels(channel, 'video'), [model, 'other']);
  assert.ok(calls.every(c => c.method === 'GET' && c.url === root + '/v1/models'));
  assert.deepEqual(calls.map(c => c.headers.get('authorization')), ['Bearer one', 'Bearer two']);
  const options = videoCatalogOptions({ channel_type: 'meaicc', api_model: model,
    durations: [{ value: '4s', cost: 1 }, { value: '15s', cost: 77 }] });
  assert.deepEqual(options.durations.map(d => d.cost), [77]);
  assert.equal(options.defaultDuration, '15s');
  assert.equal(cfg.model.features.videoToVideo, true);
});

test('all six text presets send nested JSON and omit media, then stream immediately without exposing credentials', async t => {
  const combos = ['16:9', '9:16', '1:1'].flatMap(ratio => [10, 15].map(duration => ({ ratio, duration })));
  const { calls, delays } = upstream(t, ...combos.flatMap(() => [created, ready, movie()]));
  for (const [index, combo] of combos.entries()) {
    const out = await generate({ aspectRatio: combo.ratio, duration: combo.duration + 's' });
    assert.equal(out.url, '');
    assert.deepEqual(Buffer.from(await out.content.arrayBuffer()), video);
    const [post, get, file] = calls.slice(index * 3);
    assert.deepEqual(JSON.parse(post.body), { model, input: { prompt }, parameters: { resolution: '720p', ...combo } });
    assert.equal(post.url, endpoint);
    assert.equal(post.method, 'POST');
    assert.equal(post.headers.get('content-type'), 'application/json');
    assert.equal(get.url, endpoint + '/' + created.task_id);
    assert.equal(get.method, 'GET');
    assert.ok([post, get].every(c => c.headers.get('authorization') === 'Bearer fixture-key' && c.redirect === 'error'));
    assert.equal(file.url, ready.object);
    assert.equal(file.headers.has('authorization'), false);
    assert.equal(file.headers.has('cookie'), false);
  }
  assert.deepEqual(delays, Array(6).fill(20000));
});

test('polling respects the 20-second floor even after transient errors and Retry-After', async t => {
  const progress = [];
  const status = (code, wait) => new Response(null, { status: code, headers: { 'Retry-After': wait } });
  const { calls, delays } = upstream(t, created, status(429, '2'), status(503, '35'), { status: 'PENDING' },
    new Error('network error'), { status: 'RUNNING', progress: 57 }, ready, movie());
  await (await generate({}, value => progress.push(value))).content.arrayBuffer();
  assert.deepEqual(progress, [57]);
  assert.equal(delays.length, 6);
  assert.ok(delays.every(d => d >= 20000));
  assert.equal(delays[1], 20000);
  assert.equal(delays[2], 35000);
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  assert.ok(calls.slice(1, -1).every(c => c.url === endpoint + '/task-one'));
});

test('first frame, first + last and mixed references use signed GETs and preserve source roles', async t => {
  const { bucket, puts, deleted } = await bucketFixture(t);
  const { calls } = upstream(t, ...Array.from({ length: 3 }, () => [created, ready, movie()]).flat());
  const saved = { generationId: 'gen', pointers: ['/cache/s3?bucket=' + bucket.id + '&key=user-space/gen-ref-0.png'] };
  const inputs = [
    [{ frameMode: 'first_frame', files: [image] }, ['first_frame']],
    [{ frameMode: 'first_last', files: [image, image] }, ['first_frame', 'last_frame']],
    [{ files: [image, image], referenceAudios: [audio], referenceVideos: [clip] },
      ['reference_image', 'reference_image', 'reference_voice', 'reference_video']],
  ];
  for (const [options, types] of inputs) {
    await (await generate(options, undefined, saved)).content.arrayBuffer();
    const { input, parameters } = JSON.parse(calls.at(-3).body);
    assert.deepEqual(input.media.map(m => m.type), types);
    assert.equal(input.prompt, prompt);
    assert.equal(parameters.ratio, options.frameMode ? undefined : '16:9');
    assert.equal(new URL(input.media[0].url).pathname, '/private/user-space/gen-ref-0.png');
    for (const { url } of input.media) {
      const signed = new URL(url);
      assert.equal(signed.origin, 'https://storage.invalid');
      assert.ok(signed.searchParams.has('X-Amz-Signature'));
      assert.equal(signed.searchParams.get('X-Amz-Expires'), '1800');
      assert.ok(!url.includes(bucket.secretKey));
    }
  }
  assert.deepEqual(puts.map(p => p.type), ['image/png', 'image/png', 'audio/wav', 'video/mp4']);
  assert.deepEqual(puts.map(p => p.data), [png, png, wav, video]);
  assert.deepEqual(deleted, puts.map(item => item.key));
  assert.ok(deleted.every(key => key.startsWith('user-space/meaicc-input/')));
  assert.equal(new Set(deleted).size, deleted.length);
});

test('a partial staging error cleans only temporary objects and never starts a paid task', async t => {
  const { puts, deleted } = await bucketFixture(t, 2);
  const { calls } = upstream(t);
  await assert.rejects(generate({ files: [image], referenceAudios: [audio] }), error => {
    assert.equal(error.name, 'ProviderError');
    assert.doesNotMatch(error.message, /secret fixture/);
    return true;
  });
  assert.equal(calls.length, 0);
  assert.deepEqual(deleted, puts.map(item => item.key));
});

test('failed statuses preserve safe detail, redact private input and never replay creation', async t => {
  const failed = () => Response.json({ status: 'FAILED: policy rejected ' + prompt +
    ' fixture-key https://storage.invalid/file?X-Amz-Signature=hidden' }, { headers: { 'x-request-id': 'trace42' } });
  const { calls } = upstream(t, failed(), created, failed(), new Response(null, { status: 503 }), new Error('network error'));
  for (let i = 0; i < 2; i++) await assert.rejects(generate(), error => {
    assert.match(error.message, /policy rejected/);
    assert.match(error.message, /trace42/);
    assert.doesNotMatch(error.message, /fixture-key|synthetic|hidden|storage.invalid/);
    return true;
  });
  await assert.rejects(generate(), /503/);
  await assert.rejects(generate(), { name: 'ProviderError' });
  assert.deepEqual(calls.map(c => c.method), ['POST', 'POST', 'GET', 'POST', 'POST']);
});

test('invalid task IDs, unknown states, unsafe redirects, incomplete files and bad signatures fail closed', async t => {
  const invalid = [{ id: 'ignored', status: 'RUNNING' }, { task_id: '..' }, { task_id: 'a/b' }];
  const { calls } = upstream(t, ...invalid, created, { status: 'UNKNOWN' }, created, { ...ready, id: 'wrong' },
    created, { ...ready, object: '' }, created, { ...ready, object: 'http://127.0.0.1/private' },
    created, ready, Response.redirect('http://localhost/secret'), created, ready, new Response(video, { status: 206 }),
    created, ready, new Response('not a movie', { headers: { 'Content-Type': 'application/octet-stream' } }));
  for (const _ of invalid) await assert.rejects(generate(), /Missing video job ID/);
  for (let i = 0; i < 6; i++) await assert.rejects(generate(), { name: 'ProviderError' });
  await assert.rejects((await generate()).content.arrayBuffer(), /Invalid MP4/);
  assert.ok(calls.every(c => [endpoint, endpoint + '/task-one', ready.object].includes(c.url)));
});

test('unsupported specifications and ambiguous media never pass the options check', () => {
  for (const options of [
    { aspectRatio: '4:3' }, { resolution: '480p' }, { duration: '4s' }, { duration: '30s' },
    { frameMode: 'last_frame', files: [image] }, { frameMode: 'first_last', files: [image] },
    { frameMode: 'first_frame', files: [image], referenceVideos: [clip] }, { frameMode: null },
    { referenceAudios: Array(4).fill(audio) }, { generateAudio: false }, { prompt: ' ' },
  ]) assert.throws(() => resolveVideoOptions(cfg, { prompt, ...options }));
});

test('the wait deadline stops polling the same task and releases temporary media', async t => {
  const { puts, deleted } = await bucketFixture(t);
  const { calls } = upstream(t, created, { status: 'PENDING' });
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + (calls.length >= 2 ? 1_000_000 : 0));
  await assert.rejects(generate({ files: [image] }), /Media generation timed out/);
  assert.deepEqual(calls.map(c => c.url), [endpoint, endpoint + '/task-one']);
  assert.deepEqual(deleted, puts.map(item => item.key));
});

test('web and service admissions, discovery, private result storage, idempotency and refunds in SQLite', async t => {
  const web = require('../app/api/generate/sora/route').POST;
  const service = require('../app/api/v1/videos/route').POST;
  const v1 = require('../lib/v1-media');
  const admin = require('../app/api/admin/video-channels/models/route');
  const jobs = require('../lib/video-task');
  const { runVideo } = jobs;
  const tasks = [];
  t.mock.method(jobs, 'runVideo', (...args) => {
    const task = runVideo(...args);
    tasks.push(task);
    return task;
  });
  await require('../lib/db/ready').ensureDatabase();
  const db = require('../lib/db/connection').getAdapter();
  t.after(() => db.close());
  const user = { id: randomUUID(), role: 'admin' };
  await db.execute('INSERT INTO users (id,email,password,name,balance,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    [user.id, user.id + '@example.test', 'none', 'test', 300, 0, 0]);
  const balance = async () => (await db.execute('SELECT balance FROM users WHERE id=?', [user.id]))[0][0].balance;
  const row = async id => (await db.execute('SELECT * FROM generations WHERE id=?', [id]))[0][0];
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => ({ user }));
  t.mock.method(require('../lib/db/system-config-rate-limit'), 'getRateLimitConfig', async () => ({ videoMaxRequests: 100 }));
  t.mock.method(require('../lib/prompt-blocklist'), 'assertPromptsAllowed', async () => {});
  t.mock.method(v1, 'requireApiKey', () => undefined);
  const post = (route, fields) => route(new NextRequest('https://sanhub.invalid/', {
    method: 'POST', body: fields instanceof FormData ? fields : JSON.stringify({ prompt, ...fields }),
  }));
  const { calls } = upstream(t, { data: [{ id: model }, { id: 'other' }] }, created, ready, movie(),
    created, { status: 'FAILED: generation unavailable' }, created, ready, movie(), created, ready, movie());
  const channel = (await (await post(require('../app/api/admin/video-channels/route').POST,
    { name: model, type: 'meaicc', baseUrl: root, apiKey: 'fixture-key' })).json()).data;
  assert.equal(channel.apiKey, undefined);
  const channelId = channel.id;
  const list = () => admin.GET(new NextRequest('https://sanhub.invalid/?channelId=' + channelId));
  assert.deepEqual((await (await list()).json()).data, [model, 'other']);
  assert.equal((await post(admin.POST, { channelId, modelIds: ['other'] })).status, 400);
  assert.equal((await post(admin.POST, { channelId, modelIds: [model] })).status, 200);
  user.role = 'user';
  assert.equal((await list()).status, 403);
  const publicModel = (await v1.serviceModels()).find(m => m.publicId === model);
  const modelId = publicModel.id;
  assert.equal(publicModel.apiKey, undefined);
  const none = t.mock.method(picui, 'resolveDefaultImageBucket', async () => null);
  assert.match((await (await post(web, { modelId, files: [image] })).json()).error, /R2/);
  assert.equal((await post(service, { model, input_reference: 'data:image/png;base64,' + image.data })).status, 400);
  none.mock.restore();
  const { puts, deleted } = await bucketFixture(t);
  for (const invalid of [
    { generateAudio: false }, { frameMode: 'first_last', files: [image] }, { duration: '4s' },
    { expectedAudioCount: 1 }, { referenceVideoId: randomUUID() }, { referenceImageUrl: '/api/media/' + randomUUID() },
    { videos: ['https://other.invalid'] }, { files: [blob('image/jpeg', png)] }, { aspectRatio: '4:3' },
  ]) assert.equal((await post(web, { modelId, ...invalid })).status, 400);
  for (const invalid of [
    { generate_audio: true }, { duration: 15, seconds: 10 }, { ratio: '4:3' }, { resolution: '480p' },
    { frame_mode: 'first_last', input_reference: 'data:image/png;base64,' + image.data },
    { reference_audios: [{ audio_url: 'https://untrusted.invalid' }] },
  ]) assert.equal((await post(service, { model, ...invalid })).status, 400);
  assert.equal(tasks.length, 0);
  assert.equal(await balance(), 300);
  assert.equal(calls.length, 1);

  const form = new FormData();
  const clientRequestId = randomUUID();
  for (const [key, value] of Object.entries({ modelId, prompt, clientRequestId, frameMode: 'reference',
    duration: '15s', resolution: '720p', aspectRatio: '1:1', expectedImageCount: 1, expectedVideoCount: 1,
    expectedAudioCount: 1 })) form.set(key, String(value));
  for (const [key, type, data] of [['files', 'image/png', png], ['referenceAudios', 'audio/wav', wav],
    ['referenceVideos', 'video/mp4', video]]) form.set(key, new Blob([data], { type }));
  const response = await post(web, form);
  assert.equal(response.status, 200, await response.clone().text());
  const id = (await response.json()).data.id;
  await tasks[0];
  const completed = await row(id);
  assert.equal(completed.status, 'completed');
  assert.match(completed.result_url, /^\/cache\/s3\?/);
  assert.doesNotMatch(JSON.stringify(completed), /cdn.invalid|storage.invalid|fixture-key|X-Amz|base64/);
  assert.equal(JSON.parse(completed.params).audioCount, 1);
  const submitted = JSON.parse(calls[1].body);
  assert.deepEqual(submitted.parameters, { resolution: '720p', ratio: '1:1', duration: 15 });
  assert.deepEqual(submitted.input.media.map(m => m.type), ['reference_image', 'reference_voice', 'reference_video']);
  assert.deepEqual(puts.map(p => p.type), ['image/png', 'audio/wav', 'video/mp4', 'video/mp4']);
  assert.deepEqual(puts.at(-1).data, video);
  assert.deepEqual(deleted, puts.slice(1, 3).map(p => p.key));
  assert.equal((await (await post(web, form)).json()).data.id, id);
  assert.equal(tasks.length, 1);
  assert.equal(await balance(), 200);

  const failure = { modelId, clientRequestId: randomUUID() };
  const failedId = (await (await post(web, failure)).json()).data.id;
  await tasks[1];
  const failed = await row(failedId);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error_message, /generation unavailable/);
  assert.equal(failed.balance_refunded, 1);
  assert.equal((await (await post(web, failure)).json()).data.id, failedId);
  assert.equal(tasks.length, 2);
  assert.equal(await balance(), 200);

  const accepted = await post(service, { model, seconds: '10', input_reference: 'data:image/png;base64,' + image.data });
  assert.equal(accepted.status, 201, await accepted.clone().text());
  await tasks[2];
  const serviceRow = await row((await accepted.json()).id);
  assert.equal(serviceRow.status, 'completed');
  assert.equal(serviceRow.user_id, v1.SERVICE_OWNER);
  assert.equal(serviceRow.cost, 0);
  const firstFrame = JSON.parse(calls[6].body);
  assert.deepEqual(firstFrame.parameters, { resolution: '720p', duration: 10 });
  assert.equal(firstFrame.input.media[0].type, 'first_frame');
  assert.match(new URL(firstFrame.input.media[0].url).pathname, /-ref-0\.png$/);
  const mixed = await post(service, { model, duration: 15, ratio: '9:16',
    reference_images: [{ image_url: 'data:image/png;base64,' + image.data }],
    reference_audios: [{ audio_url: 'data:audio/wav;base64,' + audio.data }],
    reference_videos: [{ video_url: 'data:video/mp4;base64,' + clip.data }],
  });
  assert.equal(mixed.status, 201, await mixed.clone().text());
  await tasks[3];
  const last = await row((await mixed.json()).id);
  assert.equal(last.status, 'completed');
  assert.equal(last.cost, 0);
  const sent = JSON.parse(calls[9].body);
  assert.deepEqual(sent.parameters, { resolution: '720p', ratio: '9:16', duration: 15 });
  assert.deepEqual(sent.input.media.map(m => m.type), ['reference_image', 'reference_voice', 'reference_video']);
  assert.deepEqual(puts.at(-1).data, video);
  assert.equal(calls.filter(c => c.method === 'POST').length, 4);
});
