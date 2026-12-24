// Run with node --test scripts/verify-official-images.cjs. No provider calls or live database.
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
process.env.DB_TYPE = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.ADMIN_EMAIL = 'image-test@example.test';
process.env.ADMIN_PASSWORD = randomUUID();

const { generateImage } = require('../lib/image-generator');
const { imageDefaults, providers, modelBase } = require('../lib/media-providers');
const { imageInputBytes, imageRequestOptions } = require('../lib/image-request');
const {
  imageReferenceLimit, imageQualities, imageVideoLimits, imagePixelLimits, validImagePixels, imageInputMaxBytes,
} = require('../lib/image-capabilities');
const { resolveImageTarget } = require('../lib/image-target');
const { readVideo, videoSubmission } = require('../lib/video-upload');
const { referenceError } = require('../lib/video-references');

const api = 'https://fixture.invalid/prefix';
const cloud = api + '/v1/projects/example/locations/global';
const reference = { mimeType: 'image/png', data: 'data:image/png;base64,YQ==' };
const clip = { mimeType: 'video/mp4', data: 'Yg==' };
const openai = 'openai-compatible';
const latest = 'gpt-image-2.6-sunburst';
const muse = 'muse-image-2.0';
const banana = 'gemini-nano-banana-3';
const grok = 'grok-imagine-image-2.0';

function model(type, id) {
  return { id, apiModel: id, enabled: true, ...imageDefaults(type, id) };
}

function options(type, id, body, count = 0, prompt = 'test') {
  return imageRequestOptions(type, model(type, id), body, count, prompt);
}

function fixture(t) {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ url, body });
    if (url.endsWith('/interactions')) {
      return Response.json({ status: 'completed', steps: [{ type: 'model_output',
        content: [{ type: 'image', data: 'YQ==', mime_type: 'image/png' }] }] });
    }
    if (url.endsWith(':generateContent')) {
      return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: 'YQ==', mimeType: 'image/png' } }] } }] });
    }
    if (body.model?.startsWith('Qwen/')) return Response.json({ images: [{ url: 'https://media.invalid/test.png' }] });
    return Response.json({ data: [{ b64_json: 'YQ==' }] });
  });
  return async (type, id, body, images = [], videos = []) => {
    const request = { modelId: id, prompt: 'test', images, videos, ...options(type, id, body, images.length) };
    const result = await generateImage(request, {
      channel: { type, id: 'test', enabled: true }, model: model(type, id),
      effectiveBaseUrl: type === 'vertex' ? cloud : api, effectiveApiKey: 'fixture',
    });
    return { result, ...calls.at(-1) };
  };
}

test('Muse Image 2 accepts exact sizes with 16-pixel area rounding and independent 4:1 bounds', async t => {
  const generate = fixture(t);
  for (const size of ['512x512', '497x497', '1281x719', '2048x512', '512x2048', '2144x2144', '2880x1600', 'auto']) {
    assert.equal(validImagePixels('meta', muse, size), true, size);
    const { result, body } = await generate('meta', muse, { size });
    assert.equal(body.size, size);
    assert.match(result.url, /^data:image\/webp;/);
  }
  for (const size of ['16x9', '496x512', '2145x2145', '2881x1600', '2049x512', '512x2049', '0x999', 1024]) {
    assert.throws(() => options('meta', muse, { size }), /[Ii]mage/, String(size));
  }
  assert.equal(options('meta', muse, { size: '1281X719' }).size, '1281x719');
  assert.throws(() => options('meta', muse, { size: '1281x719', aspectRatio: '1:1' }), /Conflicting/);
  assert.throws(() => options('meta', muse, { quality: 'max' }), /quality/);
  assert.throws(() => options('meta', muse, {}, 11), /count/);
  assert.throws(() => options('meta', muse, {}, 1, '@Image2'), /Unknown/);
  assert.throws(() => options('meta', muse, {}, 10, '@Image1 @Image1'), /mentions/);
  assert.doesNotThrow(() => options('meta', muse, {}, 2, '@Image1 '.repeat(9)));
  assert.equal(options('meta', 'muse-image-1.0', { size: 'auto' }).size, 'auto');
  assert.equal(imagePixelLimits('meta', 'muse-image-1.0'), undefined);
});

test('every configured OpenAI model applies its own size, edit and quality contract', async t => {
  const generate = fixture(t);
  assert.equal(providers[openai].image.length, 8);
  for (const id of providers[openai].image) {
    const newest = /^gpt-image-2\.[56]-/.test(id);
    const selections = ['auto', 'low', 'medium', 'high', ...(newest ? ['xhigh', 'max'] : [])];
    assert.deepEqual(imageQualities(openai, id), selections);
    assert.equal(imageReferenceLimit(openai, id, true), 16);
    assert.throws(() => options(openai, id, {}, 17), /count/);
    if (!newest) assert.throws(() => options(openai, id, { quality: 'max' }), /quality/);
    for (const size of ['auto', '1024x640', '3840x2160', '1536x512', '512x1536']) {
      assert.equal(options(openai, id, { size }).size, size);
    }
    for (const size of ['1025x1024', '1024x624', '3840x2176', '3856x1296', '1552x512']) {
      assert.throws(() => options(openai, id, { size }), /dimensions/);
    }
    for (const [ratio, size] of Object.entries(model(openai, id).resolutions)) {
      assert.equal(validImagePixels(openai, id, size), true, id + ' ' + ratio);
    }
    const { body } = await generate(openai, id, { size: '2048x2048', quality: 'high' }, Array(16).fill(reference));
    assert.equal(body.get('size'), '2048x2048');
    assert.equal(body.getAll('image[]').length, 16);
    assert.equal(body.get('quality'), 'high');
    assert.equal((await generate(openai, id, { size: 'auto' })).body.size, 'auto');
  }
});

test('Google Developer and Cloud expose the documented ratio/tier combinations for each model', async t => {
  const generate = fixture(t);
  for (const type of ['gemini', 'vertex']) {
    const matrix = [
      [banana, 14, ['1K', '2K', '4K', '8K'], 14, true],
      ['gemini-nano-banana-2.1', 14, ['1K', '2K', '4K'], 14, true],
      ['gemini-3.1-flash-image', 14, ['512', '1K', '2K', '4K'], 14, true],
      ['gemini-3.1-flash-lite-image', 14, ['1K'], 14, true],
      ['gemini-3-pro-image', type === 'vertex' ? 14 : 10, ['1K', '2K', '4K'], 14, false],
      ['gemini-2.5-flash-image', 10, [], 3, false],
    ];
    for (const [id, ratios, sizes, count, video] of matrix) {
      const item = model(type, id);
      assert.equal(item.aspectRatios.length, ratios, id);
      assert.deepEqual(item.imageSizes, sizes);
      assert.equal(item.defaultImageSize, sizes.length ? '1K' : undefined);
      assert.equal(imageReferenceLimit(type, id, true), count);
      assert.equal(!!imageVideoLimits(type, id), video);
      assert.throws(() => options(type, id, {}, count + 1), /count/);
      if (id !== banana) assert.throws(() => options(type, id, { imageSize: '8K' }), /size/);
      for (const aspectRatio of item.aspectRatios) {
        for (const imageSize of sizes) {
          assert.equal(options(type, id, { aspectRatio, imageSize }).imageSize, imageSize);
        }
      }
      const imageSize = sizes.at(-1);
      const { body } = await generate(type, id, { aspectRatio: '16:9', imageSize }, [reference], video ? [clip] : []);
      if (type === 'gemini' && id.startsWith('gemini-nano-banana-')) {
        assert.deepEqual(body.response_format, { type: 'image', aspect_ratio: '16:9', image_size: imageSize });
        assert.equal(body.generation_config, undefined);
        assert.deepEqual(body.input.map(input => input.type), ['image', 'video', 'text']);
      } else {
        assert.equal(body.generationConfig.imageConfig.imageSize, imageSize);
        assert.equal(body.generationConfig.imageConfig.aspectRatio, '16:9');
        assert.equal(body.contents[0].parts[2]?.inlineData.mimeType, video ? 'video/mp4' : undefined);
      }
    }
  }
  const item = model('vertex', banana);
  const flash = model('gemini', 'gemini-3.1-flash-image');
  assert.equal(resolveImageTarget(flash.id, flash.resolutions, '21:9', '512').size, undefined);
  assert.equal(resolveImageTarget(flash.id, flash.resolutions, '16:9', '512').size, '688x384');
  assert.equal(resolveImageTarget(banana, item.resolutions, '16:9', '8K').size, '10880x6120');
  assert.equal(resolveImageTarget(banana, item.resolutions, '1:8', '2K').size, '704x5632');
  const { body } = await generate('vertex', banana, { size: '2048x1024' });
  assert.deepEqual(body.generationConfig.imageConfig, { imageSize: '2048x1024' });
  assert.throws(() => options('vertex', banana, { size: '2048x1024', aspectRatio: '2:1' }), /Conflicting/);
  assert.throws(() => options('vertex', banana, { imageSize: '1K', size: '2048x1024' }), /Conflicting/);
  assert.throws(() => options('gemini', banana, { size: '2048x1024' }), /dimensions/);
  assert.throws(() => options('vertex', banana, { size: '2049x2048' }), /dimensions/);
  assert.throws(() => options('vertex', banana, { size: '2049x256' }), /dimensions/);
  assert.throws(() => options('vertex', banana, { size: '511x512' }), /dimensions/);
});

test('xAI single-reference edits inherit aspect, multi-reference edits use images and native options', async t => {
  const generate = fixture(t);
  const single = await generate('xai', grok, { aspectRatio: '16:9' }, [reference]);
  assert.equal(single.body.aspect_ratio, undefined);
  assert.equal(single.body.image.url, reference.data);
  assert.equal(single.body.images, undefined);
  const multi = await generate('xai', grok, {
    imageSize: '2K', aspectRatio: '19.5:9', quality: 'medium',
  }, Array(5).fill(reference));
  assert.equal(multi.body.images.length, 5);
  assert.equal(multi.body.image, undefined);
  assert.equal(multi.body.aspect_ratio, '19.5:9');
  assert.equal(multi.body.resolution, '2k');
  assert.equal(multi.body.quality, 'medium');
  assert.throws(() => options('xai', grok, {}, 6), /count/);
  assert.throws(() => options('xai', 'grok-imagine-image', { quality: 'medium' }), /quality/);
});

test('ModelScope inline edits use data URLs without a separate image hosting request', async t => {
  const generate = fixture(t);
  const result = await generate('modelscope', 'Qwen/Qwen-Image-Edit-2509', {}, [reference]);
  assert.deepEqual(result.body.image_url, [reference.data]);
  assert.equal(result.url, api + '/v1/images/generations');
  const { body } = await generate('gitee', 'Kolors', {});
  assert.equal(body.response_format, 'b64_json');
});

test('retired public endpoints, mismatched vendors and invalid official Cloud locations are rejected', () => {
  assert.throws(() => modelBase('meta', 'image', api, latest), /protocol/);
  assert.throws(() => modelBase(openai, 'image', '', 'gpt-image-1.5'), /Retired/);
  assert.throws(() => modelBase('gemini', 'image', '', 'gemini-3-pro-image-preview'), /Retired/);
  assert.equal(modelBase(openai, 'image', api, 'gpt-image-1.5'), api + '/v1');
  const base = 'https://aiplatform.googleapis.com/v1/projects/example/locations/us';
  assert.throws(() => modelBase('vertex', 'image', base, banana), /global/);
  assert.throws(() => modelBase('vertex', 'image', base, 'gemini-nano-banana-2.1'), /global/);
  assert.equal(modelBase('vertex', 'image', base, 'gemini-3.1-flash-image'), base);
});

test('multipart upload parsing, byte and duration budgets are distinct from output parameters', async () => {
  const form = new FormData();
  form.set('prompt', 'test');
  form.append('files', new Blob(['a'], { type: 'image/png' }));
  for (let i = 0; i < 10; i++) form.append('referenceVideos', new Blob(['b'], { type: 'video/mp4' }));
  const { data, videos } = await videoSubmission(new Request(api, { method: 'POST', body: form }), 10);
  assert.deepEqual(data.files, [reference]);
  const limits = imageVideoLimits('vertex', banana);
  assert.equal(limits.videos, videos.length);
  assert.equal(referenceError(limits, 1, [10, 12], 160), undefined);
  assert.match(referenceError(limits, 1, [limits.maxSeconds, 1], 160), /duration/);
  await assert.rejects(readVideo(videos[0], limits), /Invalid/);
  assert.throws(() => imageInputBytes('gemini', banana, [reference], imageInputMaxBytes('gemini', banana)), /too large/);
  assert.equal(imageInputBytes('gemini', banana, [reference], 50), 51);
});

test('legacy catalog reads refresh model limits while preserving account overrides and prices', async () => {
  const { createImageChannel, importImageModels, getImageModelsByChannel } = require('../lib/db/image-channels');
  const { getSafeImageModels } = require('../lib/db/image-catalog');
  const { getImageModelWithChannel } = require('../lib/db/image-catalog-runtime');
  const channel = await createImageChannel({ name: 'test', type: 'gemini', baseUrl: api, apiKey: 'old', enabled: true });
  const item = { name: 'test', channelId: channel.id, apiModel: banana, description: '', sortOrder: 1, enabled: true,
    ...imageDefaults('gemini', banana), costPerGeneration: 731, baseUrl: api + '/other', apiKey: 'override',
    aspectRatios: ['1:1'], imageSizes: ['1K', '2K'], defaultImageSize: '2K' };
  assert.equal(await importImageModels([item]), 1);
  const [saved] = await getImageModelsByChannel(channel.id);
  const { model: full } = await getImageModelWithChannel(saved.id);
  const [safe] = await getSafeImageModels(true);
  assert.equal(full.costPerGeneration, 731);
  assert.equal(safe.costPerGeneration, 731);
  assert.equal(safe.defaultImageSize, '2K');
  assert.equal('apiKey' in safe, false);
  assert.equal(full.aspectRatios.length, 14);
  assert.equal(safe.imageSizes.includes('8K'), true);
  assert.deepEqual(safe.resolutions, full.resolutions);
});

test('V1 rejects invalid options before admission and replays a private object without exposing its URL', async t => {
  const { submitImage } = require('../lib/v1-images');
  const token = randomUUID();
  process.env.V1_API_KEY = token;
  t.after(() => { delete process.env.V1_API_KEY; });
  const endpoint = api + '/v1/images/generations';
  const submit = fields => submitImage(new Request(endpoint, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: latest, prompt: 'test', ...fields }),
  }), false);
  const { SERVICE_OWNER } = require('../lib/v1-media');
  t.mock.method(require('../lib/v1-media'), 'serviceModels', async () => [{ kind: 'image', id: latest }]);
  t.mock.method(require('../lib/db/image-catalog-runtime'), 'getImageModelWithChannel', async () => ({
    channel: { type: openai, enabled: true }, model: model(openai, latest), effectiveBaseUrl: api, effectiveApiKey: 'test',
  }));
  const admission = t.mock.method(require('../lib/db/generation-client-request'), 'admitGeneration', async () => ({
    generation: { id: 'example', status: 'completed', userId: SERVICE_OWNER, createdAt: 0 }, created: false,
  }));
  t.mock.method(require('../lib/db/generation-lookup-reads'), 'getGenerationMedia', async () => ({
    resultUrl: '/cache/s3?bucket=test&key=folder/example.png', userId: SERVICE_OWNER,
  }));
  const bucket = t.mock.method(require('../lib/s3-cache'), 'fetchBucketObject', async (pointer, req) => {
    assert.equal(pointer.key, 'folder/example.png');
    assert.equal(req.headers.get('Authorization'), null);
    return new Response('a', { headers: { 'Content-Type': 'image/png' } });
  });
  assert.equal((await submit({ size: '3840x3840' })).status, 400);
  assert.equal(admission.mock.callCount(), 0);
  const response = await submit({ size: 'auto', response_format: 'b64_json' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await response.json()).data[0].b64_json, 'YQ==');
  const url = await submit({ size: 'auto', response_format: 'url' });
  assert.equal(new URL((await url.json()).data[0].url).pathname, '/api/v1/images/example/content');
  assert.equal(bucket.mock.callCount(), 1);
});
