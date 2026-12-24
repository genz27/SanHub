// node --test scripts/verify-reference-admission.cjs
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { NextRequest } = require('next/server');
const { videoReferenceDigest, readVideo } = require('../lib/video-upload');
const { videoReferenceLimits } = require('../lib/video-references');
const { imageDefaults, videoDefaults } = require('../lib/media-providers');
const { referenceSources, addStoredReferences } = require('../lib/reference-video');
process.env.DB_TYPE = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.ADMIN_EMAIL = 'reference-test@example.test';
process.env.ADMIN_PASSWORD = randomUUID();

function box(name, ...chunks) {
  const bytes = Buffer.concat([Buffer.alloc(8), ...chunks]);
  bytes.writeUInt32BE(bytes.length);
  bytes.write(name, 4);
  return bytes;
}
function clip(marker) {
  const mdhd = Buffer.alloc(24);
  mdhd.writeUInt32BE(1000, 12);
  mdhd.writeUInt32BE(2000, 16);
  const media = box('mdia', box('hdlr', Buffer.alloc(8), Buffer.from('vide')), box('mdhd', mdhd));
  return Buffer.concat([box('moov', box('trak', media)), box('mdat', Buffer.from(marker))]);
}

test('numeric counts are exact and single-video size is bounded before reading', async () => {
  const limits = videoReferenceLimits('meta', 'muse-video-2.0');
  await assert.rejects(readVideo({ type: 'video/mp4', size: 50 * 1024 * 1024 + 1 }, limits), /50 MiB/);
  for (const count of [null, '1.0', ' 1', '1e0', [], {}, false, 2, -1, 1.1]) {
    assert.throws(() => referenceSources({ expectedImageCount: count }, 1, 0), /参考图/);
  }
  assert.equal(referenceSources({ expectedVideoCount: '1' }, 0, 1).videoCount, 1);
});

test('both submission routes authorize originals, keep source order and reject before admission', async t => {
  const { getAdapter } = require('../lib/db/connection');
  await require('../lib/db/ready').ensureDatabase();
  const db = getAdapter();
  t.after(() => db.close());
  const imageId = randomUUID();
  const videoId = randomUUID();
  const user = randomUUID();
  const original = clip('original');
  const upload = clip('upload');
  const pointer = '/cache/s3?bucket=private&key=media/' + videoId + '.mp4';
  const source = { referenceImageUrl: '/api/media/' + imageId, referenceVideoId: videoId };
  const fields = { modelId: 'model', prompt: 'render' };
  const jpeg = 'data:image/jpeg;base64,YQ==';
  await db.execute("INSERT INTO users (id,email,password,name,created_at,updated_at) VALUES (?,'owner@example.test','test','owner',1,1)", [user]);
  for (const [id,type,url] of [[imageId,'gemini-image',jpeg],[videoId,'sora-video',pointer]]) {
    await db.execute("INSERT INTO generations (id,user_id,type,status,result_url,created_at,updated_at) VALUES (?,?,?,'completed',?,1,1)",
      [id, user, type, url]);
  }
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => ({ user: { id: user, role: 'admin' } }));
  t.mock.method(require('../lib/db/system-config-rate-limit'), 'getRateLimitConfig', async () => ({
    imageMaxRequests: 100, videoMaxRequests: 100,
  }));
  t.mock.method(require('../lib/prompt-blocklist'), 'assertPromptsAllowed', async () => {});
  const makeConfig = (type, apiModel, defaults) => ({
    channel: { type, enabled: true },
    model: { id: 'model', apiModel, enabled: true, ...defaults(type, apiModel) },
    effectiveBaseUrl: 'https://mock.invalid', effectiveApiKey: 'fixture',
  });
  let video = makeConfig('gemini', 'gemini-omni-1.2-flash', videoDefaults);
  let image = makeConfig('gemini', 'gemini-nano-banana-3', imageDefaults);
  t.mock.method(require('../lib/db/video-catalog-runtime'), 'getVideoModelWithChannel', async () => video);
  t.mock.method(require('../lib/db/image-catalog-runtime'), 'getImageModelWithChannel', async () => image);
  const admitted = [];
  t.mock.method(require('../lib/db/generation-client-request'), 'admitGeneration', async input => {
    admitted.push(input);
    return { generation: { id: 'job', ...input }, created: false };
  });
  let storageReads = 0;
  let mode = 'normal';
  const outbound = t.mock.method(global, 'fetch', async () => { throw new Error('Unexpected fetch'); });
  const originalResponse = () => new Response(original, { headers: { 'content-type': 'video/mp4' } });
  t.mock.method(require('../lib/s3-cache'), 'fetchBucketObject', async (p, request) => {
    storageReads++;
    assert.equal(request.headers.has('cookie'), false);
    assert.equal(p.key, 'media/' + videoId + '.mp4');
    if (mode === 'redirect') return Response.redirect('https://external.invalid/');
    if (mode === 'large') return new Response('x', { headers: { 'Content-Type': 'video/mp4', 'Content-Length': '99000000' } });
    return originalResponse();
  });
  t.mock.method(require('../lib/media-stream'), 'streamMediaFile', async (_request, value, id) => {
    assert.equal(value, 'file:' + videoId + '.mp4');
    assert.equal(id, videoId);
    return originalResponse();
  });
  const postImage = require('../app/api/generate/image/route').POST;
  const postVideo = require('../app/api/generate/sora/route').POST;
  const request = (post, data) => post(new NextRequest('https://app.invalid/submit', {
    method: 'POST', body: data instanceof FormData ? data : JSON.stringify({ ...fields, ...data }),
  }));
  async function reject(post, data) {
    const n = admitted.length;
    const result = await request(post, data);
    assert.equal(result.status, 400);
    assert.equal(admitted.length, n);
    return (await result.json()).error;
  }
  for (const post of [postImage, postVideo]) {
    assert.match(await reject(post, { ...source, expectedImageCount: 2 }), /参考图/);
    assert.match(await reject(post, { ...source, expectedVideoCount: '2' }), /参考视频/);
    await reject(post, { referenceVideoId: 'https://external.invalid/movie' });
    await reject(post, { referenceVideoUrl: 'https://external.invalid/movie' });
    await reject(post, { referenceImageUrl: 'https://external.invalid/picture' });
    await reject(post, { referenceVideoId: imageId });
    await reject(post, { reference_images: [{ image_url: jpeg }] });
    await reject(post, { reference_videos: [{ video_url: 'invalid' }] });
    const wrongField = new FormData();
    wrongField.append('modelId', fields.modelId);
    wrongField.append('prompt', fields.prompt);
    wrongField.append('ref', new Blob(['ignored'], { type: 'video/mp4' }), 'ref.mp4');
    await reject(post, wrongField);
    await reject(post, { referenceImageUrl: 'data:video/mp4;base64,YQ==' });
    assert.equal((await request(post, { referenceImageUrl: jpeg, expectedImageCount: 1 })).status, 200);
    assert.equal(admitted.at(-1).params.sourceGenerationId, undefined);
    assert.equal(admitted.at(-1).params.imageCount, 1);
    await reject(post, { referenceImageUrl: '/api/media/' + videoId });
    assert.equal((await request(post, { ...source, expectedVideoCount: 1, expectedImageCount: 1 })).status, 200);
    const form = new FormData();
    for (const [key,value] of Object.entries({ ...fields, ...source, expectedVideoCount: '2', expectedImageCount: '2' })) {
      form.set(key, value);
    }
    form.set('files', new Blob(['b'], { type: 'image/png' }), 'upload.png');
    form.set('referenceVideos', new Blob([upload], { type: 'video/mp4' }), 'upload.mp4');
    const response = await request(post, form);
    assert.equal(response.status, 200, await response.text());
    const params = admitted.at(-1).params;
    assert.equal(params.sourceGenerationId, imageId);
    assert.equal(params.sourceVideoGenerationId, videoId);
    assert.equal(params.videoCount, 2);
    assert.equal(params.imageCount, 2);
    assert.equal(params.referenceDigest, videoReferenceDigest([
      { mimeType: 'image/jpeg', data: jpeg }, { mimeType: 'image/png', data: 'data:image/png;base64,Yg==' },
      ...[original, upload].map(buffer => ({ mimeType: 'video/mp4', data: buffer.toString('base64') })),
    ]));
  }
  assert.equal(storageReads, 4);
  await db.execute("UPDATE generations SET user_id='other' WHERE id=?", [videoId]);
  await reject(postVideo, source);
  await db.execute("UPDATE users SET role='admin',disabled=1 WHERE id=?", [user]);
  await reject(postVideo, source);
  await db.execute('UPDATE users SET disabled=0 WHERE id=?', [user]);
  await db.execute("UPDATE generations SET status='failed' WHERE id=?", [videoId]);
  await reject(postImage, source);
  assert.equal(storageReads, 4);
  await db.execute("UPDATE generations SET status='completed',result_url=? WHERE id=?", ['file:' + videoId + '.mp4',videoId]);
  assert.equal((await request(postVideo, source)).status, 200);
  await db.execute('UPDATE generations SET result_url=? WHERE id=?', ['https://external.invalid/movie',videoId]);
  await reject(postVideo, source);
  await db.execute('UPDATE generations SET result_url=? WHERE id=?', [pointer,videoId]);
  mode = 'redirect';
  await reject(postImage, source);
  mode = 'large';
  await reject(postVideo, source);
  const sources = referenceSources({ referenceVideoId: videoId }, 0, 0);
  await assert.rejects(addStoredReferences(sources, [], [], { userId:user, signal:AbortSignal.timeout(5000),
    maxImageBytes:100, maxVideoBytes:50*1048576, maxBytes:100000000, bytes:0 }), /50 MiB/);
  const reads = storageReads;
  video = makeConfig('xai', 'grok-imagine-video-1.5', videoDefaults);
  image = makeConfig('meta', 'muse-image-2.0', imageDefaults);
  await reject(postVideo, source);
  await reject(postImage, source);
  assert.equal(storageReads, reads);
  assert.equal(outbound.mock.callCount(), 0);
});
