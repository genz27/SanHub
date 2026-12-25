// node --test scripts/verify-minimax-service.cjs
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NextRequest } = require('next/server');
const { apiBase, modelBase, videoDefaults, supportsProvider } = require('../lib/media-providers');
const { videoCatalogOptions } = require('../lib/db/video-catalog-parse');
const { listProviderModels } = require('../lib/native-api');
const { resolveVideoOptions, generateNativeVideo } = require('../lib/sora');
const { H3_MODEL, H3_MAX_BODY_BYTES, h3Ratios, minimaxOutput, minimaxSize } = require('../lib/minimax-limits');
const root = 'https://h3.invalid/prefix';
const config = {
  channel: { type: 'minimax', enabled: true },
  model: { id: 'h3', apiModel: H3_MODEL, enabled: true, ...videoDefaults('minimax', H3_MODEL) },
  effectiveBaseUrl: root + '/v1', effectiveApiKey: 'fixture',
};
const png = Buffer.alloc(32);
png.write('89504e470d0a1a0a0000000d49484452', 'hex');
png.writeUInt32BE(512, 16);
png.writeUInt32BE(512, 20);
const image = { mimeType: 'image/png', data: png.toString('base64') };
const imageUrl = 'data:image/png;base64,' + image.data;
const clip = { mimeType: 'video/mp4', data: 'dmlkZW8=' };
const sound = { mimeType: 'audio/mpeg', data: 'YXVkaW8=' };
const resolve = params => resolveVideoOptions(config, { prompt: 'lighthouse', ...params });

test('H3 provider stays separate from generic OpenAI and verifies each key with read-only V2 queries', async t => {
  assert.equal(supportsProvider('minimax', 'image'), false);
  assert.equal(apiBase('minimax', ''), 'https://h3.aigpu.cn/v2');
  for (const suffix of ['', '/', '/v1', '/v2/']) assert.equal(apiBase('minimax', root + suffix), root + '/v2');
  assert.equal(modelBase('openai-video', 'video', root, 'minimax-h3'), root + '/v1');
  assert.throws(() => modelBase('minimax', 'video', root, 'minimax-h3'));
  assert.throws(() => modelBase('meta', 'video', root, H3_MODEL));
  assert.throws(() => modelBase('minimax', 'video', root, 'some-other-model'));
  const keys = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    assert.equal(init.method, 'GET');
    assert.equal(url, root + '/v2/query/video_generation?page_num=1&page_size=1&filter.model=MiniMax-H3');
    keys.push(init.headers.Authorization);
    return Response.json(keys.length < 3 ? { items: [], total: 0 } : { data: [] });
  });
  const channel = { id: 'fixture', type: 'minimax', baseUrl: root, apiKey: 'a,b,a' };
  assert.deepEqual(await listProviderModels(channel, 'video'), [H3_MODEL]);
  assert.deepEqual(keys, ['Bearer a', 'Bearer b']);
  await assert.rejects(listProviderModels(channel, 'video'), /Invalid H3/);
});

test('H3 exposes twelve tariffs at both output resolutions, matching every V2 pixel size', () => {
  const catalog = videoCatalogOptions({
    channel_type: 'minimax', api_model: H3_MODEL, durations: JSON.stringify(config.model.durations),
  });
  assert.equal(catalog.defaultDuration, '8s');
  assert.equal(catalog.durations.length, 12);
  assert.equal(resolve({}).resolution, '768P');
  for (const resolution of ['768P', '2K']) {
    for (const ratio of h3Ratios) {
      assert.deepEqual(minimaxOutput(minimaxSize(ratio, resolution)), { ratio, resolution });
      for (let n = 4; n <= 15; n++) {
        const options = resolve({ duration: n + 's', resolution, aspectRatio: ratio });
        assert.equal(options.duration.cost, 100);
        assert.deepEqual(options.h3Body, { model: 'MiniMax-H3', duration: n, ratio, resolution,
          generate_audio: true, content: [{ type: 'text', text: 'lighthouse' }] });
      }
    }
  }
  assert.equal(minimaxSize('21:9', '2K'), '3360x1440');
  assert.equal(minimaxSize('16:9', '768P'), '1344x768');
});

test('H3 sends ordered media with explicit roles, data URIs, and sound preference to V2', async t => {
  let submission;
  t.mock.method(global, 'fetch', async (url, init) => {
    if (init.method === 'POST') {
      assert.equal(url, root + '/v2/video_generation');
      submission = JSON.parse(init.body);
      return Response.json({ task_id: 'id' });
    }
    if (url.endsWith('/content')) return new Response('video');
    return Response.json({ task: { id: 'id', status: 'succeeded' } });
  });
  const result = await generateNativeVideo({ prompt: 'test', duration: '15s', resolution: '2K',
    files: [image, { ...image, data: imageUrl }], referenceVideos: [clip], referenceAudios: [sound],
    aspectRatio: 'adaptive', generateAudio: false }, undefined, config);
  assert.equal(result.cost, 100);
  assert.equal(await result.content.text(), 'video');
  assert.deepEqual(submission, {
    model: H3_MODEL, duration: 15, resolution: '2K', generate_audio: false, ratio: 'adaptive',
    content: [
      { type: 'text', text: 'test' },
      ...[imageUrl, imageUrl].map(url => ({ type: 'image_url', role: 'reference_image', image_url: { url } })),
      { type: 'video_url', role: 'reference_video', video_url: { url: 'data:video/mp4;base64,' + clip.data } },
      { type: 'audio_url', role: 'reference_audio', audio_url: { url: 'data:audio/mpeg;base64,' + sound.data } },
    ],
  });
  for (const frameMode of ['first_frame', 'last_frame', 'first_last']) {
    const both = frameMode === 'first_last';
    const { h3Body } = resolve({ frameMode, files: both ? [image, image] : [image] });
    assert.equal(h3Body.ratio, 'adaptive');
    assert.deepEqual(h3Body.content.slice(1).map(item => item.role), both ? ['first_frame', 'last_frame'] : [frameMode]);
  }
});

test('invalid combinations and oversized UTF-8 / base64 payloads are rejected before dispatch', () => {
  for (const invalid of [
    { frameMode: 'first_last', files: [image] }, { frameMode: 'last_frame', files: [image], referenceAudios: [sound] },
    { frameMode: 'first_frame', files: [image], referenceVideos: [clip] }, { frameMode: null },
    { generateAudio: 0 }, { aspectRatio: 'adaptive' }, { aspectRatio: 'adaptive', referenceAudios: [sound] },
    { files: Array(10).fill(image) }, { referenceAudios: Array(4).fill(sound) },
    { files: Array(9).fill(image), referenceAudios: [sound], referenceVideos: Array(3).fill(clip) },
    { resolution: '768p' }, { duration: '3s' }, { duration: '16s' }, { prompt: '\u2600'.repeat(33334) },
  ]) assert.throws(() => resolve(invalid));
  const prompt = '"'.repeat(6000) + '\u2600';
  const data = 'AAAA';
  const base = resolve({ prompt, referenceVideos: [{ ...clip, data }] }).h3Body;
  const remaining = H3_MAX_BODY_BYTES - Buffer.byteLength(JSON.stringify(base)) + data.length;
  const bytes = Math.floor(remaining / 4) * 4;
  const request = length => ({ prompt, referenceVideos: [{ ...clip, data: 'A'.repeat(length) }] });
  assert.ok(resolve(request(bytes)));
  assert.throws(() => resolve(request(bytes + 4)), /64 MiB/);
});

test('web and service routes reject ambiguous inputs before billing, keep first-frame compatibility and separate metadata', async t => {
  const web = require('../app/api/generate/sora/route').POST;
  const service = require('../app/api/v1/videos/route').POST;
  const v1 = require('../lib/v1-media');
  t.mock.method(v1, 'requireApiKey', () => undefined);
  t.mock.method(v1, 'serviceModels', async () => [{ kind: 'video', publicId: H3_MODEL, channelType: 'minimax', id: 'h3' }]);
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => ({ user: { id: 'fixture' } }));
  t.mock.method(require('../lib/db/system-config-rate-limit'), 'getRateLimitConfig', async () => ({ videoMaxRequests: 100 }));
  t.mock.method(require('../lib/prompt-blocklist'), 'assertPromptsAllowed', async () => {});
  let current = config;
  t.mock.method(require('../lib/db/video-catalog-runtime'), 'getVideoModelWithChannel', async () => current);
  const jobs = [], requests = [];
  t.mock.method(require('../lib/db/generation-client-request'), 'admitGeneration', async input => {
    jobs.push(input);
    return { generation: { ...input, id: 'job', createdAt: 1000 }, created: true };
  });
  t.mock.method(require('../lib/video-task'), 'runVideo', async (_, payload) => { requests.push(payload); });
  const post = (fn, fields) => fn(new NextRequest('https://app.invalid/', { method: 'POST',
    body: fields instanceof FormData ? fields : JSON.stringify({ prompt: 'test',
      ...(fn === web ? { modelId: 'h3' } : { model: 'minimax-h3' }), ...fields }) }));
  for (const invalid of [
    { expectedAudioCount: '1' }, { generateAudio: null }, { referenceAudios: [] }, { reference_audios: [] },
    { frameMode: 'last_frame' }, { frameMode: 'invalid' }, { frameMode: 'first_last', files: [image] },
  ]) assert.equal((await post(web, invalid)).status, 400);
  for (const invalid of [
    { ratio: 'adaptive' }, { size: '2560x1440', resolution: '768P' }, { size: '100x200' },
    { input_reference: imageUrl, frame_mode: 'last_frame' }, { reference_audios: [{ audio_url: 'https://elsewhere.invalid' }] },
    { generate_audio: 'no' }, { resolution: '1080p' }, { duration: 11.5 },
  ]) assert.equal((await post(service, invalid)).status, 400);
  current = { ...config, channel: { type: 'openai-video', enabled: true }, model: { ...config.model, apiModel: 'minimax-h3' } };
  assert.equal((await post(web, { generateAudio: true })).status, 400);
  const form = new FormData();
  form.append('modelId', 'h3');
  form.append('prompt', 'test');
  form.append('referenceAudios', new Blob([png], { type: 'audio/wav' }));
  assert.equal((await post(web, form)).status, 400);
  assert.equal(jobs.length, 0);
  current = config;
  form.delete('referenceAudios');
  form.append('generateAudio', 'false');
  form.append('frameMode', 'first_last');
  form.append('duration', '13s');
  form.append('resolution', '2K');
  for (let i = 0; i < 2; i++) form.append('files', new Blob([png], { type: 'image/png' }));
  const accepted = await post(web, form);
  assert.equal(accepted.status, 200, await accepted.text());
  assert.equal(jobs[0].cost, 100);
  assert.equal(jobs[0].params.generateAudio, false);
  assert.equal(jobs[0].params.aspectRatio, 'adaptive');
  assert.equal(jobs[0].params.duration, '13s');
  assert.ok(!JSON.stringify(jobs[0]).includes('base64'));
  assert.equal(requests[0].files.length, 2);
  assert.equal(requests[0].frameMode, 'first_last');
  assert.equal((await post(service, { input_reference: imageUrl, seconds: '9' })).status, 201);
  assert.equal(requests[1].frameMode, 'first_frame');
  assert.equal((await post(service, { model: H3_MODEL, reference_images: [{ image_url: imageUrl }],
    size: '3360x1440', duration: 15, generate_audio: false })).status, 201);
  assert.equal(requests[2].frameMode, 'reference');
  assert.equal(requests[2].resolution, '2K');
  assert.equal(requests[2].aspectRatio, '21:9');
  assert.equal(requests[2].generateAudio, false);
});
