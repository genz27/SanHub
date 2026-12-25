// node --test scripts/verify-video-prepare.cjs (requires ffmpeg, ffprobe and libx264)
require('./load-typescript.cjs');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareReferenceVideo, prepareVideoReferences } = require('../lib/video-prepare');
const { readVideo, VideoInputError } = require('../lib/video-upload');
const { referenceError, videoReferenceLimits } = require('../lib/video-references');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-check-'));
const originalTemp = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
process.env.TMPDIR = process.env.TEMP = process.env.TMP = root;
after(() => {
  for (const [name, value] of Object.entries(originalTemp)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});
const muse = videoReferenceLimits('meta', 'muse-video-2.0');
const h3 = videoReferenceLimits('minimax', 'MiniMax-H3');
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const options = { timeout: 30000, windowsHide: true };
const run = args => execFileSync(ffmpeg, ['-v', 'error', '-nostdin', '-filter_threads', '1', ...args], options);
const source = (buffer, type = 'video/mp4') => ({ type, buffer, size: buffer.length });
const file = name => path.join(root, name);
const pendingFolders = () => fs.readdirSync(root).filter(name => name.startsWith('sanhub-video-'));

function fixture(name, size, fps, duration, sound = 0, videoFilter = '') {
  const mov = name.endsWith('.mov');
  run(['-f', 'lavfi', '-i', 'color=red:s=' + size + ':r=' + fps + ':d=' + duration + videoFilter,
    ...(sound ? ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=' + sound, '-c:a', mov ? 'pcm_s16le' : 'aac'] : []),
    '-threads', '1', '-pix_fmt', 'yuv420p', '-g', '120', '-c:v', mov ? 'mpeg4' : 'libx264',
    ...(mov ? [] : ['-preset', 'ultrafast']), file(name)]);
  return source(fs.readFileSync(file(name)), mov ? 'video/quicktime' : 'video/mp4');
}

function inspect(result, name) {
  const bytes = Buffer.from(result.file.data, 'base64');
  assert.equal(result.file.mimeType, 'video/mp4');
  fs.writeFileSync(file(name), bytes);
  const { streams } = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-of', 'json', '-show_streams', file(name)], options));
  const [video, ...audio] = streams;
  assert.equal(video.codec_name, 'h264');
  assert.ok(!video.side_data_list?.some(item => item.rotation));
  return { size: video.width + 'x' + video.height, rate: video.avg_frame_rate, audio: audio.map(item => item.codec_name) };
}

test('compliant MP4 is byte-identical for both models and other providers keep strict behavior', async () => {
  const clip = fixture('original.mp4', '1280x720', 24, 4);
  for (const limits of [muse, h3]) {
    const result = await prepareReferenceVideo(new Blob([clip.buffer], { type: clip.type }), limits);
    assert.equal(result.seconds, 4);
    assert.deepEqual(Buffer.from(result.file.data, 'base64'), clip.buffer);
  }
  const omni = videoReferenceLimits('gemini', 'gemini-omni-1.2-flash');
  await assert.rejects(prepareReferenceVideo(clip, omni), VideoInputError);
  await assert.rejects(prepareReferenceVideo(clip, omni, { startMs: 0, durationMs: 2500 }), VideoInputError);
});

test('Muse converts 1080p and bakes in display rotation while preserving AAC', async () => {
  const input = fixture('wide.mp4', '1920x1080', 30, 4, 4.05);
  const result = await prepareReferenceVideo(input, muse);
  assert.equal(result.seconds, 4);
  assert.deepEqual(inspect(result, 'fitted.mp4'), { size: '1280x720', rate: '24/1', audio: ['aac'] });
  // Change only the display matrix of a real track, across FFmpeg versions.
  const header = input.buffer.indexOf('tkhd') + 4;
  assert.ok(header > 4);
  const matrix = header + (input.buffer[header] === 1 ? 52 : 40);
  for (const [offset, value] of [[0, 0], [4, 65536], [12, -65536], [16, 0]]) {
    input.buffer.writeInt32BE(value, matrix + offset);
  }
  await assert.rejects(readVideo(input, h3, true), VideoInputError);
  const portrait = await prepareReferenceVideo(input, muse);
  assert.deepEqual(inspect(portrait, 'portrait.mp4'), { size: '720x1280', rate: '24/1', audio: ['aac'] });
  const upright = await prepareReferenceVideo(input, h3);
  assert.deepEqual(inspect(upright, 'upright.mp4'), { size: '1080x1920', rate: '30/1', audio: ['aac'] });
});

test('H3 transcodes MOV video and PCM, cuts at a non-keyframe and bounds the AAC tail', async () => {
  const input = fixture('two-colors.mov', '320x240', 12, 16, 16.04, ",drawbox=color=blue:t=fill:enable='gte(t,4)'");
  await assert.rejects(prepareReferenceVideo(input, h3), /时长/);
  const result = await prepareReferenceVideo(input, h3, { startMs: 4580, durationMs: 2021 });
  assert.equal(result.seconds, 2);
  assert.deepEqual(inspect(result, 'selected.mp4'), { size: '340x256', rate: '24/1', audio: ['aac'] });
  const pixel = run(['-i', file('selected.mp4'), '-vf', 'scale=1:1', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  assert.ok(pixel[2] > 200 && pixel[0] < 30);
  const tail = await prepareReferenceVideo(input, h3, { startMs: 1040, durationMs: 15000 });
  assert.equal(tail.seconds, 15);
  assert.deepEqual(inspect(tail, 'tail.mp4').audio, ['aac']);
  await assert.rejects(prepareReferenceVideo(input, h3, { startMs: 1041, durationMs: 15000 }), /超出/);
  for (const [startMs, durationMs] of [[-1, 2000], [0.5, 2000], [0, 1999], [0, 15001], [0, 2000.5]]) {
    await assert.rejects(prepareReferenceVideo(input, h3, { startMs, durationMs }), VideoInputError);
  }
  const last = await prepareReferenceVideo(input, h3, { startMs: 0, durationMs: 10958 });
  assert.equal(referenceError(h3, 0, [result.seconds, result.seconds, last.seconds], 1000), undefined);
});

test('long sources require explicit selection and clips keep the whole image with padding', async () => {
  const input = fixture('long.mp4', '512x384', 8, 31);
  await assert.rejects(prepareReferenceVideo(input, muse), /时长/);
  const selected = await prepareReferenceVideo(input, muse, { startMs: 1000, durationMs: 30000 });
  assert.equal(selected.seconds, 30);
  assert.deepEqual(inspect(selected, 'maximum.mp4'), { size: '960x720', rate: '24/1', audio: [] });
  await assert.rejects(prepareReferenceVideo(input, muse, { startMs: 1001, durationMs: 30000 }), /超出/);
  const odd = fixture('odd-aspect.mp4', '600x400', 24, 4);
  const padded = await prepareReferenceVideo(odd, muse);
  assert.equal(inspect(padded, 'padded.mp4').size, '960x720');
  const border = run(['-i', file('padded.mp4'), '-vf', 'crop=2:2:0:0', '-frames:v', '1',
    '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  assert.ok(border.every(value => value < 10));
});

test('H3 recompresses a valid 47 MiB MP4 before base64 transport', async () => {
  const clip = fixture('large.mp4', '320x320', 24, 2);
  const bytes = Buffer.alloc(47 * 1024 * 1024);
  clip.buffer.copy(bytes);
  bytes.writeUInt32BE(bytes.length - clip.size, clip.size);
  bytes.write('free', clip.size + 4);
  const result = await prepareReferenceVideo(source(bytes), h3);
  assert.equal(result.seconds, 2);
  assert.ok(Buffer.byteLength(result.file.data, 'base64') < clip.size * 2);
});

test('mixed original and selected clips use the prepared byte budget and retain order', async () => {
  const stored = fixture('stored.mp4', '640x360', 30, 30);
  const upload = fixture('short-upload.mp4', '320x320', 24, 5);
  const trim = { startMs: 14500, durationMs: 10000 };
  const { clips, bytes } = await prepareVideoReferences([stored, upload], h3, stored.size + upload.size + 37, [trim, null]);
  assert.deepEqual(clips.map(c => c.seconds), [10, 5]);
  assert.deepEqual(Buffer.from(clips[1].file.data, 'base64'), upload.buffer);
  assert.equal(bytes, Buffer.byteLength(clips[0].file.data, 'base64') + upload.size + 37);
  const retry = await prepareReferenceVideo(stored, h3, trim);
  assert.equal(retry.file.data, clips[0].file.data);
  const tail = fixture('boundary.mp4', '320x320', 24, 15, 15.05);
  assert.equal((await prepareReferenceVideo(tail, h3)).seconds, 15);
});

test('reject malformed media, excessive audio, upload and output sizes, abort work and clean up', async () => {
  const audio = fixture('long-audio.mp4', '320x320', 24, 3, 16);
  await assert.rejects(prepareReferenceVideo(audio, h3), /时长/);
  const invalid = source(Buffer.from('invalid'));
  await assert.rejects(prepareReferenceVideo(invalid, h3), VideoInputError);
  await assert.rejects(prepareReferenceVideo(invalid, h3, { startMs: 0, durationMs: 2000 }), VideoInputError);
  await assert.rejects(prepareReferenceVideo({ ...invalid, size: 100_000_001 }, muse), VideoInputError);
  const short = fixture('short.mp4', '320x320', 24, 1);
  await assert.rejects(prepareReferenceVideo(short, h3), /时长/);
  const clip = fixture('limit.mp4', '320x320', 24, 3);
  await assert.rejects(prepareReferenceVideo(clip, { ...h3, maxVideoBytes: 512 }), VideoInputError);
  assert.deepEqual(pendingFolders(), []);
});

test('active and queued work cancels cleanly, overflow fails immediately and slots are reusable', async () => {
  const clip = fixture('queued.mp4', '320x320', 24, 3);
  const selection = { startMs: 100, durationMs: 2000 };
  const controller = new AbortController();
  const tasks = Array.from({ length: 9 }, () => prepareReferenceVideo(clip, h3, selection, controller.signal));
  setTimeout(() => controller.abort(), 10);
  const settled = await Promise.allSettled(tasks);
  assert.ok(settled.slice(0, 8).every(item => item.status === 'rejected' && item.reason.name === 'AbortError'));
  assert.match(settled[8].reason.message, /繁忙/);
  assert.equal((await prepareReferenceVideo(clip, h3, selection)).seconds, 2);
  assert.deepEqual(pendingFolders(), []);
});
