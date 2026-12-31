import { createHash } from 'node:crypto';
import { formatUploadLimit, MAX_AUDIO_UPLOADS, MAX_VIDEO_INPUT_BYTES, videoSizeError, type VideoLimits } from './video-references';
import { MAX_REFERENCE_BYTES, validReference, type ReferenceImage } from './media-input';
import { canTrimVideo, type VideoTrim } from './video-trim';

export class VideoInputError extends Error {}
export type VideoSource = Blob | { type: string; size: number; buffer: Buffer };

export function parseVideoTrims(value: unknown, count: number, limits: VideoLimits): (VideoTrim | null)[] {
  if (value === undefined) return [];
  const invalid = new VideoInputError('参考视频选段无效，请重新选择片段');
  if (!count || !canTrimVideo(limits) || typeof value !== 'string' || value.length > 1024) throw invalid;
  let items: unknown;
  try { items = JSON.parse(value); } catch { throw invalid; }
  if (!Array.isArray(items) || items.length !== count) throw invalid;
  let minimumMs = 0;
  return items.map(item => {
    if (item !== null) {
      if (typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 2 ||
          !Number.isSafeInteger(item.startMs) || item.startMs < 0 ||
          !Number.isSafeInteger(item.durationMs) || item.durationMs < limits.minSeconds * 1000 ||
          item.durationMs > limits.maxSeconds * 1000 || !Number.isSafeInteger(item.startMs + item.durationMs)) throw invalid;
    }
    minimumMs += item?.durationMs ?? limits.minSeconds * 1000;
    if (minimumMs > limits.maxTotalSeconds * 1000) throw invalid;
    return item;
  });
}

// The app accepts inline JPEG, PNG and WebP images. Read the header without
// rasterising high-resolution images into application memory.
export function validateVideoImages(provider: string, files: ReferenceImage[]) {
  if (!['meta', 'minimax', 'meaicc'].includes(provider) || !files.length) return;
  const sizeOf: (bytes: Buffer) => { width: number; height: number; type: string } = require('next/dist/compiled/image-size');
  for (const file of files) {
    let image;
    try {
      if (provider === 'minimax' && !validReference(file)) throw new Error();
      const bytes = Buffer.from(file.data.slice(file.data.indexOf(',') + 1), 'base64');
      image = sizeOf(bytes);
      if ('image/' + (image.type === 'jpg' ? 'jpeg' : image.type) !== file.mimeType) throw new Error();
    } catch {
      throw new VideoInputError('请上传有效的 JPEG、PNG 或 WebP 参考图');
    }
    if (provider === 'minimax') {
      const ratio = image.width / image.height;
      if (![image.width, image.height].every(side => Number.isInteger(side) && side >= 256 && side <= 5760) ||
          ratio < 0.4 || ratio > 2.5) {
        throw new VideoInputError('MiniMax 参考图每边须为 256–5760 像素，宽高比为 0.4–2.5');
      }
    } else if (provider === 'meta' && ![image.width, image.height].every(side => Number.isInteger(side) && side >= 16 && side <= 16384)) {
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

export async function videoSubmission(request: Request, limits: number | { images: number; videos: number; audios: number } = 5) {
  const body = boundedVideoBody(request);
  if (!body.headers.get('content-type')?.includes('multipart/form-data')) {
    const data = await body.json();
    if (data?.referenceVideos != null) throw new Error('Video files require multipart uploads');
    if (data?.referenceAudios !== undefined) throw new Error('Audio files require multipart uploads');
    return { data, videos: [] as VideoSource[], audios: [] as VideoSource[] };
  }
  const form = await body.formData();
  for (const field of ['expectedImageCount', 'expectedVideoCount', 'expectedAudioCount', 'referenceImageUrl',
    'referenceVideoId', 'referenceVideoTrims', 'clientRequestId', 'frameMode', 'generateAudio']) {
    if (form.getAll(field).length > 1) throw new VideoInputError('Duplicate reference parameter');
  }
  let total = 0;
  form.forEach((field, name) => {
    if (!(field instanceof Blob)) return;
    if (name !== 'files' && name !== 'referenceVideos' && name !== 'referenceAudios') {
      throw new VideoInputError('无法识别上传的素材字段');
    }
    total += field.size;
  });
  if (total > MAX_VIDEO_INPUT_BYTES) throw new VideoInputError('Reference files too large');
  const images = form.getAll('files');
  const videos = form.getAll('referenceVideos');
  const audios = form.getAll('referenceAudios');
  const max = typeof limits === 'number' ? { videos: limits, images: 20, audios: MAX_AUDIO_UPLOADS } : limits;
  if (images.length > max.images || videos.length > max.videos || audios.length > max.audios ||
      videos.some(value => !(value instanceof Blob)) || audios.some(value => !(value instanceof Blob))) {
    throw new Error('Invalid reference uploads');
  }
  const files = await Promise.all(images.map(async file => {
    if (!(file instanceof Blob) || file.size > MAX_REFERENCE_BYTES) throw new Error('Invalid image');
    return { mimeType: file.type, data: 'data:' + file.type + ';base64,' + Buffer.from(await file.arrayBuffer()).toString('base64') };
  }));
  form.delete('referenceVideos');
  form.delete('referenceAudios');
  return { data: { ...Object.fromEntries(form), files }, videos: videos as VideoSource[], audios: audios as VideoSource[] };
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
    if (data.toString('latin1', pos + 4, pos + 8) === type) matches.push(data.subarray(pos + header, pos + length));
    pos += length;
  }
  return matches;
}

function sampleEntries(table: Buffer) {
  const [description] = boxes(table, 'stsd');
  const count = description.readUInt32BE(4);
  if (!count || count > 1024) throw new Error('Invalid media sample description');
  const entries: Buffer[] = [];
  for (let i = 0, pos = 8; i < count; i++) {
    const length = description.readUInt32BE(pos);
    if (length < 36 || length > description.length - pos) throw new Error('Invalid media sample entry');
    entries.push(description.subarray(pos, pos + length));
    pos += length;
  }
  return entries;
}

// ISO 14496-1 descriptors use a variable-length size of one to four bytes.
function descriptor(data: Buffer, tag: number) {
  if (data[0] !== tag) throw new Error('Invalid audio descriptor');
  let length = 0;
  for (let i = 1; i <= 4 && i < data.length; i++) {
    length = length * 128 + (data[i] & 127);
    if (data[i] < 128 && i + 1 + length <= data.length) return data.subarray(i + 1, i + 1 + length);
    if (data[i] < 128) break;
  }
  throw new Error('Invalid audio descriptor size');
}

function aacOrMp3(entry: Buffer) {
  const codec = entry.toString('latin1', 4, 8);
  if (codec === '.mp3' || codec === 'mp3 ' || codec === 'aac ') return true;
  if (codec !== 'mp4a') return false;
  // The mp4a tag alone does not identify the MPEG audio object type.
  const version = entry.readUInt16BE(16);
  if (version > 2) return false;
  const children = entry.subarray([36, 52, 72][version]);
  const wave = boxes(children, 'wave')[0];
  const [esds] = boxes(wave ?? children, 'esds');
  if (!esds) return false;
  const es = descriptor(esds.subarray(4), 3);
  const flags = es[2];
  let offset = (flags & 128) ? 5 : 3;
  if (flags & 64) offset += 1 + es[offset];
  if (flags & 32) offset += 2;
  const config = descriptor(es.subarray(offset), 4);
  if ([0x66, 0x67, 0x68, 0x69, 0x6b].includes(config[0])) return true;
  if (config[0] !== 0x40) return false;
  const audio = descriptor(config.subarray(13), 5);
  return [1, 2, 3, 4, 5, 6, 17, 19, 20, 23, 29].includes(audio[0] >> 3);
}

// Check both the display transform and the encoded dimensions. Portrait phone
// videos often use a landscape track with a 90-degree display transform.
function checkGeometry(track: Buffer, table: Buffer, limits: VideoLimits, requireUpright: boolean) {
  const [header] = boxes(track, 'tkhd');
  const matrix = header[0] === 1 ? 52 : 40;
  const h3 = limits.minimax;
  if ((!h3 || requireUpright) && (header.readInt32BE(matrix) !== 65536 || header.readInt32BE(matrix + 4) !== 0 ||
      header.readInt32BE(matrix + 12) !== 0 || header.readInt32BE(matrix + 16) !== 65536)) {
    throw new VideoInputError('参考视频不能带旋转信息，请先将旋转应用到画面');
  }
  const width = header.readUInt32BE(matrix + 36) / 65536;
  const height = header.readUInt32BE(matrix + 40) / 65536;
  const error = videoSizeError(limits, width, height);
  if (error) throw new VideoInputError(error);
  for (const entry of sampleEntries(table)) {
    if (h3 && !['avc1', 'avc3', 'hvc1', 'hev1'].includes(entry.toString('latin1', 4, 8))) {
      throw new VideoInputError('MiniMax 参考视频仅支持 H.264 或 H.265 编码');
    }
    const encoded = videoSizeError(limits, entry.readUInt16BE(32), entry.readUInt16BE(34));
    if (encoded) throw new VideoInputError(encoded);
  }
}

// stsz / duration alone accepts variable-rate tracks averaging 24 fps.
// Permit rounding only when the timebase cannot represent one frame exactly.
function checkFrameRate(table: Buffer, timescale: number, ticks: number, limits: VideoLimits) {
  const [timing] = boxes(table, 'stts');
  const samples = boxes(table, 'stsz')[0] ?? boxes(table, 'stz2')[0];
  const h3 = limits.minimax;
  const fps = h3 ? 60 : limits.fps;
  const count = samples?.readUInt32BE(8);
  const rows = timing?.readUInt32BE(4);
  const error = new VideoInputError(h3 ? 'MiniMax 参考视频帧率须为 23.976–60 fps' : '参考视频必须为 ' + fps + ' fps 恒定帧率');
  if (!count || count > limits.maxSeconds * fps || !rows || rows > count ||
      timing.length < 8 + rows * 8 || (!h3 && timescale < fps)) throw error;
  if (h3 && (count * timescale * 1000 < 23976 * ticks || count * timescale > 60 * ticks)) throw error;
  let frames = 0;
  let elapsed = 0;
  for (let row = 0; row < rows; row++) {
    const n = timing.readUInt32BE(8 + row * 8);
    const delta = timing.readUInt32BE(12 + row * 8);
    if (!n || n > count - frames || !delta) throw error;
    if (!h3 && (delta < Math.floor(timescale / fps) || delta > Math.ceil(timescale / fps))) throw error;
    frames += n;
    elapsed += n * delta;
    if (!h3 && Math.abs(elapsed * fps - frames * timescale) >= fps) throw error;
  }
  if (frames !== count || elapsed !== ticks) throw error;
}

export async function readVideo(file: VideoSource, limits: VideoLimits, requireUpright = false) {
  const max = limits.maxVideoBytes ?? limits.maxBytes;
  if (file.size > max) throw new VideoInputError('单段参考视频不能超过 ' + formatUploadLimit(max));
  if (!file.size ||
      !(file.type === 'video/mp4' || (limits.mov && file.type === 'video/quicktime'))) {
    throw new VideoInputError('请检查参考视频格式和大小');
  }
  const bytes = 'buffer' in file ? file.buffer : Buffer.from(await file.arrayBuffer());
  if (bytes.length !== file.size) throw new VideoInputError('参考视频大小不匹配');
  const h3 = limits.minimax;
  const movies = boxes(bytes, 'moov');
  if (movies.length !== 1 || !boxes(bytes, 'mdat').some(data => data.length)) throw new Error('Invalid video');
  const [movie] = movies;
  if (requireUpright) {
    // A long audio track or edit list can extend the presentation beyond the video track.
    const [header] = boxes(movie, 'mvhd');
    if (header) {
      const scale = header.readUInt32BE(header[0] === 1 ? 20 : 12);
      const ticks = header[0] === 1 ? Number(header.readBigUInt64BE(24)) : header.readUInt32BE(16);
      if (!scale || header[0] > 1 || ticks / scale > limits.maxSeconds) {
        throw new VideoInputError('参考视频总时长超限，请重新选段');
      }
    }
  }
  let seconds: number | undefined;
  for (const track of boxes(movie, 'trak')) {
    const [media] = boxes(track, 'mdia');
    const handler = media && boxes(media, 'hdlr')[0]?.toString('latin1', 8, 12);
    if (h3 && handler === 'soun') {
      const [info] = boxes(media, 'minf');
      const [table] = boxes(info, 'stbl');
      if (!sampleEntries(table).every(aacOrMp3)) throw new VideoInputError('MiniMax 参考视频的音轨须为 AAC 或 MP3');
    }
    if (handler !== 'vide') continue;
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
    if (h3 || limits.fps || limits.sizes?.length) {
      const [info] = boxes(media, 'minf');
      const [table] = boxes(info, 'stbl');
      if (h3 || limits.sizes?.length) checkGeometry(track, table, limits, requireUpright);
      if (h3 || limits.fps) checkFrameRate(table, timescale, ticks, limits);
    }
  }
  if (seconds === undefined) throw new Error('Missing video track');
  return { seconds, file: { mimeType: file.type, data: bytes.toString('base64') } };
}
