// node --test scripts/verify-minimax-input.cjs
require('./load-typescript.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { videoReferenceLimits, referenceError } = require('../lib/video-references');
const { videoSubmission, readVideo, validateVideoImages, VideoInputError } = require('../lib/video-upload');
const { readMinimaxAudios } = require('../lib/minimax-input');
const limits = videoReferenceLimits('minimax', 'MiniMax-H3');
const source = (type, buffer) => ({ type, buffer, size: buffer.length });
const request = body => new Request('https://example.invalid', { method: 'POST', body });

// Metadata-only fixtures. No decoder, media service or provider credentials.
function png(width, height) {
  const bytes = Buffer.alloc(32);
  bytes.write('89504e470d0a1a0a0000000d49484452', 'hex');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return { mimeType: 'image/png', data: bytes.toString('base64') };
}

test('H3 images enforce both geometry bounds, aspect ratio, bytes and declared type', () => {
  const check = file => validateVideoImages('minimax', [file]);
  for (const [w, h] of [[256, 640], [640, 256], [5760, 5760]]) check(png(w, h));
  for (const [w, h] of [[255, 256], [256, 641], [641, 256], [5761, 5760]]) {
    assert.throws(() => check(png(w, h)), /256/);
  }
  assert.throws(() => check({ ...png(512, 512), mimeType: 'image/jpeg' }), VideoInputError);
  assert.throws(() => check({ ...png(512, 512), data: 'A'.repeat(14_000_000) }), VideoInputError);
});

function box(type, ...parts) {
  const bytes = Buffer.concat([Buffer.alloc(8), ...parts]);
  bytes.writeUInt32BE(bytes.length);
  bytes.write(type, 4);
  return bytes;
}

function track(kind, codec, { width, height, frames, scale, delta, esds }) {
  const video = kind === 'vide';
  const header = Buffer.alloc(84);
  header.writeUInt32BE(width * 65536, 76);
  header.writeUInt32BE(height * 65536, 80);
  const time = Buffer.alloc(24);
  time.writeUInt32BE(scale, 12);
  time.writeUInt32BE(frames * delta, 16);
  const entry = Buffer.alloc(28);
  if (video) {
    entry.writeUInt16BE(width, 24);
    entry.writeUInt16BE(height, 26);
  }
  const extra = !video && esds ? box('esds', esds) : Buffer.alloc(0);
  const description = box('stsd', Buffer.from('0000000000000001', 'hex'), box(codec, entry, extra));
  const sizes = Buffer.alloc(12);
  sizes.writeUInt32BE(frames, 8);
  const timing = Buffer.alloc(16);
  timing.writeUInt32BE(1, 4);
  timing.writeUInt32BE(frames, 8);
  timing.writeUInt32BE(delta, 12);
  const table = box('stbl', description, box('stsz', sizes), box('stts', timing));
  const handler = box('hdlr', Buffer.alloc(8), Buffer.from(kind));
  return box('trak', box('tkhd', header), box('mdia', box('mdhd', time), handler, box('minf', table)));
}

function video(options = {}) {
  const spec = { width: 1280, height: 720, frames: 60, delta: 1000, scale: 30000, ...options };
  const picture = track('vide', options.codec || 'avc1', spec);
  const sound = options.audio ? track('soun', options.audio, spec) : Buffer.alloc(0);
  return source(options.type || 'video/mp4', Buffer.concat([box('moov', picture, sound), box('mdat', Buffer.alloc(1))]));
}

test('H3 accepts H.264/H.265, MP4/MOV, AAC/MP3 tracks and fractional frame rates', async () => {
  assert.equal(limits.minimax, true);
  const esds = Buffer.from('000000000380808022000000048080801440150002ab000400000000000005808080021190068080800102', 'hex');
  const cases = [
    { frames: 48, scale: 24000, delta: 1001, audio: 'mp4a', esds },
    { frames: 900, scale: 60000, codec: 'hvc1', type: 'video/quicktime' },
    { frames: 60, codec: 'hev1', audio: '.mp3' }, { codec: 'avc3', width: 256, height: 640 },
  ];
  for (const spec of cases) {
    const clip = video(spec);
    const { file, seconds } = await readVideo(clip, limits);
    assert.equal(file.mimeType, clip.type);
    assert.deepEqual(Buffer.from(file.data, 'base64'), clip.buffer);
    assert.equal(seconds, (spec.frames ?? 60) * (spec.delta ?? 1000) / (spec.scale ?? 30000));
  }
  assert.equal(referenceError(limits, 0, [2, 6, 7], 1), undefined);
  assert.ok(referenceError(limits, 0, [2, 6, 7.001], 1));
  assert.ok(referenceError(limits, 0, [2, 2, 2, 2], 1));
});

test('H3 rejects unsupported video and audio metadata before dispatch', async () => {
  for (const spec of [{ codec: 'av01' }, { scale: 23975 }, { frames: 122, scale: 61000 }, { frames: 59 },
    { frames: 451 }, { width: 255 }, { width: 5761 }, { width: 256, height: 641 }, { type: 'video/webm' },
    { audio: 'ac-3' }, { audio: 'mp4a' }, { audio: 'Opus' }]) {
    await assert.rejects(readVideo(video(spec), limits), VideoInputError);
  }
  await assert.rejects(readVideo({ ...video(), size: 50 * 1024 * 1024 + 1 }, limits), /50 MiB/);
});

function wave(seconds) {
  const size = seconds * 2;
  const bytes = Buffer.alloc(44 + size);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(2, 24);
  bytes.writeUInt32LE(2, 28);
  bytes.writeUInt16LE(1, 32);
  bytes.writeUInt16LE(8, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(size, 40);
  return source('audio/x-wav', bytes);
}

function mp3(count) {
  const headers = [Buffer.from('49443304000000000000', 'hex')];
  for (let i = 0; i < count; i++) {
    const frame = Buffer.alloc(i % 2 ? 120 : 96);
    frame.write(i % 2 ? 'fffb2400' : 'fffb1400', 'hex');
    headers.push(frame);
  }
  return source('audio/mp3', Buffer.concat(headers));
}

test('reference audio is verified by RIFF chunks or complete MP3 frames and normalized in order', async () => {
  assert.deepEqual(await readMinimaxAudios([]), []);
  const wav = wave(2);
  const mpeg = mp3(125);
  const last = wave(10);
  assert.deepEqual(await readMinimaxAudios([wav, mpeg, last]), [
    { mimeType: 'audio/wav', data: wav.buffer.toString('base64') },
    { mimeType: 'audio/mpeg', data: mpeg.buffer.toString('base64') },
    { mimeType: 'audio/wav', data: last.buffer.toString('base64') },
  ]);
  await readMinimaxAudios([wave(15)]);
  await readMinimaxAudios([mp3(625)]);
  const truncated = source('audio/mpeg', mpeg.buffer.subarray(0, -1));
  const spoofed = wave(5);
  spoofed.buffer.writeUInt32LE(1, 28);
  for (const files of [[wave(1)], [wave(16)], [wave(8), wave(8)], [wav, wav, wav, wav], [mp3(83)],
    [mp3(626)], [truncated], [spoofed], [{ ...wav, type: 'audio/mpeg' }], [{ ...mpeg, type: 'audio/wav' }],
    [{ ...mpeg, size: 15 * 1024 * 1024 + 1 }], [{ ...wav, type: 'audio/flac' }]]) {
    await assert.rejects(readMinimaxAudios(files), VideoInputError);
  }
});

test('MP3 timing accounts for encoder padding and never trusts a forged Xing frame count', async () => {
  const padded = mp3(627);
  const xing = 10 + 4 + 32;
  padded.buffer.write('Xing', xing);
  padded.buffer.writeUInt32BE(1, xing + 4);
  padded.buffer.writeUInt32BE(1, xing + 8);
  padded.buffer.write('LAME', xing + 12);
  await assert.rejects(readMinimaxAudios([padded]), /15/);
  padded.buffer.writeUIntBE(576 * 4096 + 576, xing + 12 + 21, 3);
  await readMinimaxAudios([padded]);
});

test('multipart preserves repeated audio order, forbids ambiguous controls and rejects JSON audio', async () => {
  const form = new FormData();
  form.set('expectedAudioCount', '2');
  form.set('frameMode', 'reference');
  form.set('generateAudio', 'false');
  for (const { type, buffer } of [mp3(125), wave(2)]) form.append('referenceAudios', new Blob([buffer], { type }));
  const upload = await videoSubmission(request(form));
  assert.equal(upload.data.generateAudio, 'false');
  assert.equal(upload.data.expectedAudioCount, '2');
  assert.deepEqual(upload.videos, []);
  assert.deepEqual((await readMinimaxAudios(upload.audios)).map(file => file.mimeType), ['audio/mpeg', 'audio/wav']);
  for (const field of ['generateAudio', 'frameMode', 'expectedAudioCount']) {
    const original = form.get(field);
    form.append(field, original);
    await assert.rejects(videoSubmission(request(form)), /Duplicate/);
    form.set(field, original);
  }
  form.append('referenceAudios', 'data:audio/wav;base64,AA==');
  await assert.rejects(videoSubmission(request(form)), /uploads/);
  await assert.rejects(videoSubmission(request(JSON.stringify({ referenceAudios: [] }))), /multipart/);
  assert.deepEqual((await videoSubmission(request('{}'))).audios, []);
});
