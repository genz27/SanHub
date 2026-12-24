import { createHash } from 'node:crypto';
import { formatUploadLimit, MAX_VIDEO_INPUT_BYTES, videoSizeError, type VideoLimits } from './video-references';
import { MAX_REFERENCE_BYTES, type ReferenceImage } from './media-input';

export class VideoInputError extends Error {}
export type VideoSource = Blob | { type: string; size: number; buffer: Buffer };

// The app accepts inline JPEG, PNG and WebP images. Read the header without
// rasterising high-resolution images into application memory.
export function validateVideoImages(provider: string, files: ReferenceImage[]) {
  if (provider !== 'meta' || !files.length) return;
  const sizeOf: (bytes: Buffer) => { width: number; height: number; type: string } = require('next/dist/compiled/image-size');
  for (const file of files) {
    let image;
    try {
      const bytes = Buffer.from(file.data.slice(file.data.indexOf(',') + 1), 'base64');
      image = sizeOf(bytes);
      if ('image/' + (image.type === 'jpg' ? 'jpeg' : image.type) !== file.mimeType) throw new Error();
    } catch {
      throw new VideoInputError('请上传有效的 JPEG、PNG 或 WebP 参考图');
    }
    if (![image.width, image.height].every(side => Number.isInteger(side) && side >= 16 && side <= 16384)) {
      throw new VideoInputError('Meta 视频参考图的宽和高须为 16–16,384 像素');
    }
  }
}

export function videoReferenceDigest(files: { mimeType: string; data: string }[]) {
  if (!files.length) return;
  const hash = createHash('sha256');
  for (const file of files) hash.update(file.mimeType).update(file.data);
  return hash.digest('hex');
}

export function boundedVideoBody(request: Request) {
  // Multipart boundaries, prompt and options are separate from the raw file budget.
  const max = MAX_VIDEO_INPUT_BYTES + 1024 * 1024;
  if (Number(request.headers.get('content-length')) > max || !request.body) throw new Error('Invalid body size');
  let bytes = 0;
  const stream = request.body.pipeThrough(new TransformStream({
    transform(chunk: Uint8Array, controller) {
      bytes += chunk.byteLength;
      if (bytes > max) throw new Error('Upload too large');
      controller.enqueue(chunk);
    },
  }));
  return new Response(stream, { headers: { 'Content-Type': request.headers.get('content-type') || '' } });
}

export async function videoSubmission(request: Request, maxVideos = 5) {
  const body = boundedVideoBody(request);
  if (!body.headers.get('content-type')?.includes('multipart/form-data')) {
    const data = await body.json();
    if (data?.referenceVideos != null) throw new Error('Video files require multipart uploads');
    return { data, videos: [] as VideoSource[] };
  }
  const form = await body.formData();
  for (const field of ['expectedImageCount', 'expectedVideoCount', 'referenceImageUrl', 'referenceVideoId']) {
    if (form.getAll(field).length > 1) throw new VideoInputError('Duplicate reference parameter');
  }
  let total = 0;
  form.forEach((field, name) => {
    if (!(field instanceof Blob)) return;
    if (name !== 'files' && name !== 'referenceVideos') throw new VideoInputError('无法识别上传的素材字段');
    total += field.size;
  });
  if (total > MAX_VIDEO_INPUT_BYTES) throw new VideoInputError('Reference files too large');
  const data = Object.fromEntries(form);
  const images = form.getAll('files');
  const videos = form.getAll('referenceVideos');
  if (images.length > 20 || videos.length > maxVideos || videos.some(value => !(value instanceof Blob))) {
    throw new Error('Invalid reference uploads');
  }
  const files = await Promise.all(images.map(async file => {
    if (!(file instanceof Blob) || file.size > MAX_REFERENCE_BYTES) throw new Error('Invalid image');
    return { mimeType: file.type, data: 'data:' + file.type + ';base64,' + Buffer.from(await file.arrayBuffer()).toString('base64') };
  }));
  return { data: { ...data, files }, videos: videos as VideoSource[] };
}

// Walk only direct ISO BMFF children, skipping the media payload without decoding frames.
function boxes(data: Buffer, type: string) {
  const matches: Buffer[] = [];
  for (let pos = 0, count = 0; pos + 8 <= data.length; count++) {
    if (count >= 1024) throw new Error('Invalid media container');
    const size = data.readUInt32BE(pos);
    const header = size === 1 ? 16 : 8;
    const length = size === 1 ? Number(data.readBigUInt64BE(pos + 8)) : size || data.length - pos;
    if (length < header || length > data.length - pos) throw new Error('Invalid media container');
    if (data.toString('ascii', pos + 4, pos + 8) === type) matches.push(data.subarray(pos + header, pos + length));
    pos += length;
  }
  return matches;
}

// Check both the display transform and the encoded dimensions. Portrait phone
// videos often use a landscape track with a 90-degree display transform.
function checkGeometry(track: Buffer, table: Buffer, limits: VideoLimits) {
  const [header] = boxes(track, 'tkhd');
  const matrix = header[0] === 1 ? 52 : 40;
  if (header.readInt32BE(matrix) !== 65536 || header.readInt32BE(matrix + 4) !== 0 ||
      header.readInt32BE(matrix + 12) !== 0 || header.readInt32BE(matrix + 16) !== 65536) {
    throw new VideoInputError('参考视频不能带旋转信息，请先将旋转应用到画面');
  }
  const width = header.readUInt32BE(matrix + 36) / 65536;
  const height = header.readUInt32BE(matrix + 40) / 65536;
  const error = videoSizeError(limits, width, height);
  if (error) throw new VideoInputError(error);
  const [description] = boxes(table, 'stsd');
  const entries = description.readUInt32BE(4);
  if (!entries || entries > 1024) throw new Error('Invalid video sample description');
  for (let i = 0, pos = 8; i < entries; i++) {
    const length = description.readUInt32BE(pos);
    if (length < 36 || length > description.length - pos) throw new Error('Invalid video sample entry');
    const encoded = videoSizeError(limits, description.readUInt16BE(pos + 32), description.readUInt16BE(pos + 34));
    if (encoded) throw new VideoInputError(encoded);
    pos += length;
  }
}

// stsz / duration alone accepts variable-rate tracks averaging 24 fps.
// Permit rounding only when the timebase cannot represent one frame exactly.
function checkFrameRate(table: Buffer, timescale: number, ticks: number, limits: VideoLimits) {
  const [timing] = boxes(table, 'stts');
  const samples = boxes(table, 'stsz')[0] ?? boxes(table, 'stz2')[0];
  const fps = limits.fps;
  const count = samples?.readUInt32BE(8);
  const rows = timing?.readUInt32BE(4);
  const error = new VideoInputError('参考视频必须为 ' + fps + ' fps 恒定帧率');
  if (!count || count > limits.maxSeconds * fps || !rows || rows > count ||
      timing.length < 8 + rows * 8 || timescale < fps) throw error;
  let frames = 0;
  let elapsed = 0;
  for (let row = 0; row < rows; row++) {
    const n = timing.readUInt32BE(8 + row * 8);
    const delta = timing.readUInt32BE(12 + row * 8);
    if (!n || n > count || delta < Math.floor(timescale / fps) || delta > Math.ceil(timescale / fps)) throw error;
    frames += n;
    elapsed += n * delta;
    if (Math.abs(elapsed * fps - frames * timescale) >= fps) throw error;
  }
  if (frames !== count || elapsed !== ticks) throw error;
}

export async function readVideo(file: VideoSource, limits: VideoLimits) {
  const max = limits.maxVideoBytes ?? limits.maxBytes;
  if (file.size > max) throw new VideoInputError('单段参考视频不能超过 ' + formatUploadLimit(max));
  if (!file.size ||
      !(file.type === 'video/mp4' || (limits.mov && file.type === 'video/quicktime'))) {
    throw new VideoInputError('请检查参考视频格式和大小');
  }
  const bytes = 'buffer' in file ? file.buffer : Buffer.from(await file.arrayBuffer());
  const movies = boxes(bytes, 'moov');
  if (movies.length !== 1 || !boxes(bytes, 'mdat').some(data => data.length)) throw new Error('Invalid video');
  const [movie] = movies;
  let seconds: number | undefined;
  for (const track of boxes(movie, 'trak')) {
    const [media] = boxes(track, 'mdia');
    if (!media || boxes(media, 'hdlr')[0]?.toString('ascii', 8, 12) !== 'vide') continue;
    if (seconds !== undefined) throw new VideoInputError('请上传仅含一条视频轨道的文件');
    const [header] = boxes(media, 'mdhd');
    if (!header || header[0] > 1) throw new Error('Invalid video header');
    const offset = header[0] === 1 ? 20 : 12;
    const ticks = header[0] === 1 ? Number(header.readBigUInt64BE(offset + 4)) : header.readUInt32BE(offset + 4);
    const timescale = header.readUInt32BE(offset);
    if (!timescale || !Number.isSafeInteger(ticks) || !ticks) throw new Error('Invalid video timebase');
    seconds = ticks / timescale;
    if (seconds < limits.minSeconds || seconds > limits.maxSeconds) {
      const range = limits.minSeconds ? limits.minSeconds + '–' + limits.maxSeconds : '≤ ' + limits.maxSeconds;
      throw new VideoInputError('参考视频时长须为 ' + range + ' 秒');
    }
    if (limits.fps || limits.sizes?.length) {
      const [info] = boxes(media, 'minf');
      const [table] = boxes(info, 'stbl');
      if (limits.sizes?.length) checkGeometry(track, table, limits);
      if (limits.fps) checkFrameRate(table, timescale, ticks, limits);
    }
  }
  if (seconds === undefined) throw new Error('Missing video track');
  return { seconds, file: { mimeType: file.type, data: bytes.toString('base64') } };
}
