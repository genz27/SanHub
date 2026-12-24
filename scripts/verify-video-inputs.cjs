// node --test scripts/verify-video-inputs.cjs
require('./load-typescript.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { NextRequest } = require('next/server');
const { videoCatalogFeatures, videoCatalogOptions } = require('../lib/db/video-catalog-parse');
const { modelBase, videoDefaults } = require('../lib/media-providers');
const { generateNativeVideo, resolveVideoOptions } = require('../lib/sora');
const { boundedVideoBody, readVideo, validateVideoImages, videoSubmission } = require('../lib/video-upload');
const {
  formatUploadLimit, videoReferenceLimits, videoOutputOptions, videoPromptError, referenceError, MUSE_VIDEO_SIZES,
} = require('../lib/video-references');

const muse = 'muse-video-2.0';
const omni = 'gemini-omni-1.2-flash';
const veo = 'veo-3.1-generate-001';
const grok = 'grok-imagine-video';
const meta = videoReferenceLimits('meta', muse);
const address = 'https://video.example.invalid';
const png = { mimeType: 'image/png', data: 'YQ==' };
const clip = { mimeType: 'video/mp4', data: 'YQ==' };

function config(type = 'meta', apiModel = muse) {
  return {
    channel: { id: 'channel', type, enabled: true },
    model: { id: 'model', apiModel, enabled: true, ...videoDefaults(type, apiModel) },
    effectiveApiKey: 'fixture',
    effectiveBaseUrl: type === 'vertex' ? address + '/v1/projects/demo/locations/global' : address,
  };
}

test('100 MB raw upload budget is shared by image and video forms with separate multipart headroom', async () => {
  const { imageInputMaxBytes } = require('../lib/image-capabilities');
  const max = 100_000_000;
  assert.equal(meta.maxBytes, max);
  assert.equal(formatUploadLimit(meta.maxBytes), '100 MB');
  assert.equal(referenceError(meta, 1, [4], max), undefined);
  assert.match(referenceError(meta, 1, [4], max + 1), /too large/);
  assert.equal(imageInputMaxBytes('meta', 'muse-image-2.0'), max);
  assert.equal(imageInputMaxBytes('vertex', 'gemini-nano-banana-3'), max);
  assert.equal(formatUploadLimit(videoReferenceLimits('gemini', omni).maxBytes), '14 MiB');
  assert.equal(formatUploadLimit(imageInputMaxBytes('gemini', 'gemini-nano-banana-3')), '14 MiB');
  const req = length => new Request(address, {
    method: 'POST', body: 'test', headers: { 'Content-Length': String(length) },
  });
  assert.equal(await boundedVideoBody(req(max + 8192)).text(), 'test');
  assert.throws(() => boundedVideoBody(req(max + 1048577)), /body size/);
});

test('imports expose supported defaults and existing catalogs preserve priced durations', () => {
  const initial = videoDefaults('meta', muse);
  assert.equal(initial.defaultDuration, '10s');
  assert.deepEqual(initial.durations.map(item => item.value), Array.from({ length: 27 }, (_, i) => (i + 4) + 's'));
  const row = {
    api_model: muse, channel_type: 'meta', features: '{}', default_duration: '31s', default_aspect_ratio: 'portrait',
    aspect_ratios: [{ value: 'landscape' }, { value: '16:9' }, { value: '2:3' }],
    durations: JSON.stringify([null, { value: '4s', cost: 12 }, { value: '6s', cost: -1 },
      { value: '10s', cost: 57 }, { value: '31s', cost: 99 }]),
  };
  const result = videoCatalogOptions(row);
  assert.equal(result.defaultDuration, '10s');
  assert.equal(result.defaultAspectRatio, '9:16');
  assert.deepEqual(result.durations.map(item => item.cost), [12, 57]);
  assert.deepEqual(result.aspectRatios.map(item => item.value), Object.keys(MUSE_VIDEO_SIZES));
  assert.equal(videoCatalogFeatures(row).videoToVideo, true);
  assert.equal(videoCatalogFeatures({ ...row, api_model: 'custom' }).videoToVideo, false);
  assert.deepEqual(videoCatalogOptions({ ...row, durations: '{}' }).durations, []);
  assert.equal(videoCatalogOptions({ ...row, api_model: 'custom' }).durations.length, 3);
  assert.equal(resolveVideoOptions(config(), { aspectRatio: 'portrait' }).ratio, '9:16');
  assert.throws(() => resolveVideoOptions(config(), { resolution: '1080p' }), /resolution/);
  assert.throws(() => modelBase('xai', 'video', address, muse), /protocol/);
  const google = 'https://aiplatform.googleapis.com/v1/projects/demo/locations/';
  assert.throws(() => modelBase('vertex', 'video', google + 'global', veo), /us-central1/);
  assert.throws(() => modelBase('vertex', 'video', google + 'us-central1', omni), /global/);
});

test('model and input dependent options stay within provider combinations', () => {
  assert.equal(videoDefaults('gemini', omni).defaultDuration, '10s');
  assert.equal(videoDefaults('xai', grok).durations.length, 15);
  assert.equal(videoDefaults('xai', grok).aspectRatios.length, 9);
  assert.equal(videoReferenceLimits('xai', grok, '11s').images, 1);
  assert.equal(videoReferenceLimits('xai', grok + '-1.5').images, 14);
  assert.equal(videoReferenceLimits('xai', grok + '-1.5-lite').images, 1);
  assert.equal(videoOutputOptions('xai', grok, '8s', 1).inheritRatio, true);
  assert.equal(videoOutputOptions('xai', grok, '8s', 0, 1).defaultResolution, '');
  assert.equal(videoReferenceLimits('vertex', veo, '6s').images, 1);
  assert.equal(videoReferenceLimits('vertex', veo, '8s').images, 3);
  assert.equal(videoReferenceLimits('vertex', 'veo-3.1-fast-generate-001', '6s').images, 3);
  assert.equal(videoReferenceLimits('vertex', 'veo-3.1-lite-generate-001').images, 1);
  assert.throws(() => resolveVideoOptions(config('vertex', veo),
    { duration: '6s', files: [png, png] }), /references/);
  assert.throws(() => resolveVideoOptions(config('vertex', veo),
    { files: [{ ...png, mimeType: 'image/webp' }] }), /JPEG/);
  assert.throws(() => resolveVideoOptions(config('xai', grok + '-1.5'),
    { files: [png, png], resolution: '1080p' }), /resolution/);
  assert.throws(() => resolveVideoOptions(config('xai', grok),
    { referenceVideos: [clip], resolution: '720p' }), /resolution/);
  assert.throws(() => resolveVideoOptions(config('gemini', omni),
    { duration: '11s', referenceVideos: [clip, clip] }), /references/);
  assert.equal(videoOutputOptions('gemini', omni, '8s', 1, 2).seconds.at(-1), 10);
  assert.equal(videoReferenceLimits('vertex', omni, '10s').videos, 3);
  assert.equal(videoReferenceLimits('vertex', omni, '11s').videos, 1);
  assert.match(referenceError(meta, 0, [26, 4.01], 10), /Total/);
  assert.equal(referenceError(meta, 20, [26, 4], 10), undefined);
  assert.equal(videoPromptError('meta', muse, '@Image1跟随@Video1', 1, 1), undefined);
  assert.equal(videoPromptError('meta', muse, 'no tags', 1, 1), undefined);
  assert.equal(meta.maxVideoBytes, 50 * 1024 * 1024);
  for (const tag of ['@image1', '@Video01', '@VIDEO2']) {
    assert.match(videoPromptError('meta', muse, tag, 1, 2), /@Image1.*@Video1/);
  }
  assert.match(videoPromptError('meta', muse, '@Image2', 1, 1), /@Image2/);
  assert.match(videoPromptError('meta', muse, '@Audio1', 1, 1), /@Audio1/);
  assert.match(videoPromptError('meta', muse, 'a'.repeat(32001), 0, 0), /32,000/);
  assert.equal(videoPromptError('meta', muse, '😀'.repeat(32000), 0, 0), undefined);
  assert.equal(videoPromptError('gemini', omni, '@Video2', 0, 0), undefined);
});

// Minimal ISO BMFF metadata. No video decoding or provider account is required.
function box(type, ...parts) {
  const data = Buffer.concat([Buffer.alloc(8), ...parts]);
  data.writeUInt32BE(data.length);
  data.write(type, 4);
  return data;
}
function movie({ width = 1280, height = 720, rotated = false, version = 0, fps = 24, step = 1000,
  frames = 96, entries = [[frames, step]], multiple = false, mime = 'video/mp4' } = {}) {
  const header = Buffer.alloc(version ? 96 : 84);
  header[0] = version;
  const matrix = version ? 52 : 40;
  header.writeUInt32BE(65536, matrix);
  header.writeUInt32BE(65536, matrix + 16);
  if (rotated) header.writeUInt32BE(65536, matrix + 4);
  header.writeUInt32BE(width * 65536, matrix + 36);
  header.writeUInt32BE(height * 65536, matrix + 40);
  const mdhd = Buffer.alloc(36);
  mdhd[0] = version;
  mdhd.writeUInt32BE(fps * 1000, version ? 20 : 12);
  mdhd.writeUInt32BE(frames * step, version ? 28 : 16);
  const stsz = Buffer.alloc(12);
  stsz.writeUInt32BE(frames, 8);
  const stts = Buffer.alloc(8 + entries.length * 8);
  stts.writeUInt32BE(entries.length, 4);
  entries.forEach(([n, delta], i) => {
    stts.writeUInt32BE(n, 8 + i * 8);
    stts.writeUInt32BE(delta, 12 + i * 8);
  });
  const stsd = Buffer.alloc(44);
  stsd.writeUInt32BE(1, 4);
  stsd.writeUInt32BE(36, 8);
  stsd.writeUInt16BE(width, 40);
  stsd.writeUInt16BE(height, 42);
  const table = box('stbl', box('stsd', stsd), box('stts', stts), box('stsz', stsz));
  const media = box('mdia', box('mdhd', mdhd), box('hdlr', Buffer.alloc(8), Buffer.from('vide')), box('minf', table));
  const track = box('trak', box('tkhd', header), media);
  return new Blob([box('moov', track, multiple ? track : Buffer.alloc(0)), box('mdat', Buffer.alloc(1))], { type: mime });
}

test('Muse checks track shape, rotation, timing tables and duration before conversion', async () => {
  for (const size of Object.values(MUSE_VIDEO_SIZES)) {
    const [width, height] = size.split('x').map(Number);
    assert.equal((await readVideo(movie({ width, height }), meta)).seconds, 4);
  }
  const mov = await readVideo(movie({ version: 1, mime: 'video/quicktime', frames: 720 }), meta);
  assert.equal(mov.seconds, 30);
  await assert.rejects(readVideo(movie({ step: 1001 }), meta), /24 fps/);
  await assert.rejects(readVideo(movie({ entries: [[48, 800], [48, 1200]] }), meta), /24 fps/);
  await assert.rejects(readVideo(movie({ rotated: true }), meta), /旋转/);
  await assert.rejects(readVideo(movie({ height: 1080 }), meta), /1280x720/);
  await assert.rejects(readVideo(movie({ multiple: true }), meta), /轨道/);
  await assert.rejects(readVideo(movie({ frames: 95 }), meta), /时长/);
  await assert.rejects(readVideo(movie({ frames: 721 }), meta), /时长/);
  assert.equal((await readVideo(movie({ frames: 72 }), videoReferenceLimits('gemini', omni))).seconds, 3);
  await assert.rejects(readVideo(movie(), videoReferenceLimits('gemini', omni)), /时长/);
  await assert.rejects(readVideo(movie({ mime: 'video/quicktime' }), videoReferenceLimits('xai', grok)), /格式/);
  assert.throws(() => validateVideoImages('meta', [png]), /PNG/);
  const form = new FormData();
  for (let i = 0; i < 6; i++) form.append('referenceVideos', movie(), 'clip.mp4');
  const request = () => new Request(address, { method: 'POST', body: form });
  await assert.rejects(videoSubmission(request()), /uploads/);
  assert.equal((await videoSubmission(request(), 10)).videos.length, 6);
});

test('native payloads use model-specific resolution fields and source aspect ratios', async t => {
  const payloads = [];
  const replies = [
    { request_id: 'clip' }, { status: 'done', video: { url: address + '/result' } },
    { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: 'YQ==' }] }] },
    { name: 'job' }, { done: true, response: { videos: [{ bytesBase64Encoded: 'YQ==' }] } },
  ];
  t.mock.method(global, 'fetch', async (_, init) => {
    if (init.body) payloads.push(JSON.parse(init.body));
    return Response.json(replies.shift());
  });
  await generateNativeVideo({ prompt: 'x', files: [png], resolution: '1080p' }, undefined, config('xai', grok + '-1.5'));
  assert.equal(payloads[0].resolution, '1080p');
  assert.equal('aspect_ratio' in payloads[0], false);
  await generateNativeVideo({ prompt: 'x', resolution: '4k' }, undefined, config('gemini', omni));
  assert.deepEqual(payloads[1].response_format, { type: 'video', aspect_ratio: '16:9', duration: '10s', resolution: '4k' });
  await generateNativeVideo({ prompt: 'x', files: [png, png], resolution: '4k' }, undefined, config('vertex', veo));
  assert.deepEqual(payloads[2].parameters, { durationSeconds: 8, resolution: '4k', aspectRatio: '16:9', sampleCount: 1 });
  assert.equal(payloads[2].instances[0].referenceImages.length, 2);
});

test('Muse identifies the owner privately, polls at the documented interval and never repeats creation', async t => {
  const delays = [];
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    delays.push(delay);
    queueMicrotask(callback);
  });
  const calls = [];
  const replies = [{ status: 'queued', id: 'job' }, { status: 'in_progress' }, { status: 'completed' }, 'mp4'];
  t.mock.method(global, 'fetch', async (url, init) => {
    calls.push({ url, body: init.body && JSON.parse(init.body) });
    const reply = replies.shift();
    return reply === 'mp4' ? new Response(reply, { headers: { 'Content-Type': 'video/mp4' } }) : Response.json(reply);
  });
  await generateNativeVideo({ prompt: 'x', safety_identifier: 'client' }, undefined, config(), 'owner');
  assert.deepEqual(delays, [10000, 10000]);
  assert.equal(calls.filter(call => call.body).length, 1);
  assert.equal(calls[0].body.safety_identifier, require('node:crypto').createHash('sha256').update('owner').digest('hex'));
  assert.equal(calls[3].url, address + '/v1/videos/job/content');
});

test('v1 parses JSON and multipart, authenticates and rejects invalid combinations before admission', async t => {
  const { POST } = require('../app/api/v1/videos/route');
  const v1 = require('../lib/v1-media');
  const oldKey = process.env.V1_API_KEY;
  process.env.V1_API_KEY = 'fixture';
  t.after(() => {
    if (oldKey === undefined) delete process.env.V1_API_KEY;
    else process.env.V1_API_KEY = oldKey;
  });
  t.mock.method(v1, 'serviceModels', async () => [{ kind: 'video', publicId: muse, id: 'model' }]);
  t.mock.method(require('../lib/db/video-catalog-runtime'), 'getVideoModelWithChannel', async () => config());
  t.mock.method(require('../lib/prompt-blocklist'), 'assertPromptsAllowed', async () => {});
  const admitted = [];
  t.mock.method(require('../lib/db/generation-client-request'), 'admitGeneration', async (input, charge) => {
    admitted.push({ ...input, charge });
    return { generation: { ...input, id: 'job', createdAt: 1000 }, created: false };
  });
  const request = (body, token = 'fixture') => POST(new NextRequest(address + '/api/v1/videos', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token },
    body: body instanceof FormData ? body : JSON.stringify({ model: muse, prompt: 'test', ...body }),
  }));
  assert.equal((await request({}, 'wrong')).status, 401);
  for (const body of [{ seconds: 31 }, { seconds: '8.5' }, { size: '4096x4096' }, { prompt: '@Video1' }]) {
    assert.equal((await request(body)).status, 400);
  }
  assert.equal(admitted.length, 0);
  assert.equal((await request({ seconds: 9, size: '960x720' })).status, 200);
  assert.equal(admitted[0].charge, false);
  assert.equal(admitted[0].params.duration, '9s');
  assert.equal(admitted[0].params.aspectRatio, '4:3');
  const form = new FormData();
  form.set('model', muse);
  form.set('prompt', 'test');
  form.set('seconds', '30');
  form.set('size', '720x1280');
  assert.equal((await request(form)).status, 200);
  assert.equal(admitted[1].params.duration, '30s');
  assert.equal(admitted[1].params.aspectRatio, '9:16');
});

test('web uploads validate reference tags, size, rotation and frame rate before charging', async t => {
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => ({ user: { id: 'owner' } }));
  t.mock.method(require('../lib/db/system-config-rate-limit'), 'getRateLimitConfig', async () => ({}));
  t.mock.method(require('../lib/db/video-catalog-runtime'), 'getVideoModelWithChannel', async () => config());
  t.mock.method(require('../lib/prompt-blocklist'), 'assertPromptsAllowed', async () => {});
  const admitted = [];
  t.mock.method(require('../lib/db/generation-client-request'), 'admitGeneration', async input => {
    admitted.push(input);
    return { generation: { ...input, id: 'job' }, created: false };
  });
  const { POST } = require('../app/api/generate/sora/route');
  const request = (options, prompt = '@Video1', resolution = '720p') => {
    const form = new FormData();
    form.set('modelId', 'model');
    form.set('prompt', prompt);
    form.set('resolution', resolution);
    form.set('duration', '17s');
    form.set('aspectRatio', 'portrait');
    form.set('referenceVideos', movie(options), 'clip.mp4');
    return POST(new NextRequest(address + '/api/generate/sora', { method: 'POST', body: form }));
  };
  for (const args of [[{ rotated: true }], [{ step: 1001 }], [{ height: 1080 }], [{}, '@Video2'], [{}, '@Video1', '4k']]) {
    assert.equal((await request(...args)).status, 400);
  }
  assert.equal(admitted.length, 0);
  assert.equal((await request({})).status, 200);
  assert.equal(admitted.length, 1);
  assert.equal(admitted[0].params.duration, '17s');
  assert.equal(admitted[0].params.resolution, '720p');
  assert.equal(admitted[0].params.aspectRatio, '9:16');
  assert.equal(admitted[0].cost, 100);
  assert.equal(admitted[0].params.videoCount, 1);
});
