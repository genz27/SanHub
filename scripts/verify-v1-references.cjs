// node --test scripts/verify-v1-references.cjs
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NextRequest } = require('next/server');
const { videoDefaults } = require('../lib/media-providers');
const { videoReferenceDigest } = require('../lib/video-upload');

// Synthetic headers for the same admission checks used by web uploads.
function image(side) {
  const bytes = Buffer.from('89504e470d0a1a0a0000000d4948445200000020000000200802000000', 'hex');
  bytes.writeUInt32BE(side, 16);
  return { image_url: 'data:image/png;base64,' + bytes.toString('base64') };
}
function box(name, ...parts) {
  const bytes = Buffer.concat([Buffer.alloc(8), ...parts]);
  bytes.writeUInt32BE(bytes.length);
  bytes.write(name, 4);
  return bytes;
}
function video(marker, seconds = 4, rate = 24) {
  const track = Buffer.alloc(84);
  for (const pos of [40, 56]) track.writeUInt32BE(65536, pos);
  track.writeUInt32BE(1280 * 65536, 76);
  track.writeUInt32BE(720 * 65536, 80);
  const header = Buffer.alloc(24);
  header.writeUInt32BE(rate, 12);
  header.writeUInt32BE(rate * seconds, 16);
  const size = Buffer.alloc(12);
  size.writeUInt32BE(rate * seconds, 8);
  const timing = Buffer.concat([size, Buffer.from([0,0,0,1])]);
  timing.writeUInt32BE(1, 4);
  const description = Buffer.alloc(44);
  description.writeUInt32BE(1, 4);
  description.writeUInt32BE(36, 8);
  description.writeUInt16BE(1280, 40);
  description.writeUInt16BE(720, 42);
  const table = box('stbl', box('stsz', size), box('stts', timing), box('stsd', description));
  const media = box('mdia', box('mdhd', header), box('hdlr', Buffer.alloc(8), Buffer.from('vide')), box('minf', table));
  const bytes = Buffer.concat([box('moov', box('trak', box('tkhd', track), media)), box('mdat', Buffer.from(marker))]);
  return { video_url: 'data:video/mp4;base64,' + bytes.toString('base64') };
}

test('v1 preserves ordered Meta inputs and blocks ambiguous or unsupported references before admission', async t => {
  const { POST } = require('../app/api/v1/videos/route');
  const v1 = require('../lib/v1-media');
  const original = process.env.V1_API_KEY;
  process.env.V1_API_KEY = 'fixture';
  t.after(() => {
    if (original === undefined) delete process.env.V1_API_KEY;
    else process.env.V1_API_KEY = original;
  });
  const model = 'muse-video-2.0';
  const type = 'meta';
  const config = {
    channel: { type, enabled: true },
    model: { id: 'model', apiModel: model, enabled: true, ...videoDefaults(type, model) },
    effectiveBaseUrl: 'https://mock.invalid', effectiveApiKey: 'fixture',
  };
  t.mock.method(v1, 'serviceModels', async () => [{ kind: 'video', publicId: model, id: 'model' }]);
  t.mock.method(require('../lib/db/video-catalog-runtime'), 'getVideoModelWithChannel', async () => config);
  t.mock.method(require('../lib/prompt-blocklist'), 'assertPromptsAllowed', async () => {});
  const jobs = [];
  const dispatches = [];
  t.mock.method(require('../lib/db/generation-client-request'), 'admitGeneration', async (input, charge) => {
    jobs.push({ ...input, charge });
    return { generation: { ...input, id: 'job', createdAt: 1000 }, created: true };
  });
  t.mock.method(require('../lib/video-task'), 'runVideo', async (_, payload) => { dispatches.push(payload); });
  const post = data => POST(new NextRequest('https://app.invalid/api/v1/videos', {
    method: 'POST', headers: { Authorization: 'Bearer fixture', 'Idempotency-Key': 'fixture' },
    body: data instanceof FormData ? data : JSON.stringify({ model, prompt: 'test', ...data }),
  }));
  const pictures = [image(32), image(64)];
  const clips = [video('first'), video('second')];
  for (const invalid of [
    { reference_images: [{ file_id: 'private' }] }, { reference_videos: [{ video_id: 'foreign' }] },
    { reference_videos: [{ video_url: 'https://external.invalid/' }] }, { reference_images: [{ image_url: '/api/media/id' }] },
    { reference_videos: [{ ...clips[0], file_id: 'unknown' }] }, { reference_videos: [video('wrong', 4, 30)] },
    { reference_videos: [video('long', 27), clips[0]] }, { reference_images: [image(1)] },
    { reference_images: [] }, { reference_videos: {} }, { reference_videos: Array(6).fill(clips[0]) },
    { input_reference: pictures[0].image_url, reference_images: pictures }, { ratio: '1:1', size: '1280x720' },
    { seconds: 8, duration: 10 }, { ratio: '2:3' }, { duration: 4.5 }, { resolution: '1080p' },
    { previous_video: clips[0] }, { reference_audios: [] }, { referenceVideoId: 'foreign' },
  ]) assert.equal((await post(invalid)).status, 400);
  assert.equal(jobs.length, 0);
  assert.equal(dispatches.length, 0);
  const valid = { duration: 14, ratio: '21:9', resolution: '720p', prompt: '@Image2 @Video1',
    reference_images: pictures, reference_videos: clips };
  const accepted = await post(valid);
  assert.equal(accepted.status, 201, await accepted.text());
  const [job] = jobs;
  assert.equal(job.charge, false);
  assert.equal(job.cost, 0);
  assert.equal(job.userId, v1.SERVICE_OWNER);
  assert.equal(job.params.duration, '14s');
  assert.equal(job.params.aspectRatio, '21:9');
  assert.equal(job.params.imageCount, 2);
  assert.equal(job.params.videoCount, 2);
  const [request] = dispatches;
  assert.deepEqual(request.files.map(x => x.data), pictures.map(p => p.image_url.split(',')[1]));
  assert.deepEqual(request.referenceVideos.map(x => x.data), clips.map(p => p.video_url.split(',')[1]));
  assert.equal(job.params.referenceDigest, videoReferenceDigest([...request.files, ...request.referenceVideos]));
  assert.equal((await post({ ...valid, reference_videos: clips.slice().reverse() })).status, 201);
  assert.notEqual(job.params.referenceDigest, jobs[1].params.referenceDigest);
  const form = new FormData();
  form.set('model', model);
  form.set('prompt', 'test');
  form.set('input_reference', new Blob([Buffer.from(pictures[0].image_url.split(',')[1], 'base64')], { type:'image/png' }));
  assert.equal((await post(form)).status, 201);
  assert.equal(jobs[2].params.imageCount, 1);
  form.delete('input_reference');
  form.set('reference_videos', JSON.stringify(clips));
  assert.equal((await post(form)).status, 201);
  assert.equal(jobs[3].params.videoCount, 2);
  config.channel.type = 'xai';
  assert.equal((await post(valid)).status, 400);
  assert.equal(jobs.length, 4);
});
