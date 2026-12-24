import { MAX_VIDEO_INPUT_BYTES, type VideoLimits } from './video-references';
import { MAX_REFERENCE_BYTES } from './media-input';

export async function videoSubmission(request: Request) {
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
  const type = request.headers.get('content-type') || '';
  const body = new Response(stream, { headers: { 'Content-Type': type } });
  if (!type.includes('multipart/form-data')) {
    const data = await body.json();
    if (data?.referenceVideos != null) throw new Error('Video files require multipart uploads');
    return { data, videos: [] as Blob[] };
  }
  const form = await body.formData();
  const data = Object.fromEntries(form);
  const images = form.getAll('files');
  const videos = form.getAll('referenceVideos');
  if (images.length > 20 || videos.length > 5 || videos.some(value => !(value instanceof Blob))) {
    throw new Error('Invalid reference uploads');
  }
  const files = await Promise.all(images.map(async file => {
    if (!(file instanceof Blob) || file.size > MAX_REFERENCE_BYTES) throw new Error('Invalid image');
    return { mimeType: file.type, data: 'data:' + file.type + ';base64,' + Buffer.from(await file.arrayBuffer()).toString('base64') };
  }));
  return { data: { ...data, files }, videos: videos as Blob[] };
}

// Walk only direct ISO BMFF children, skipping the media payload without decoding frames.
function boxes(data: Buffer, type: string) {
  const matches: Buffer[] = [];
  for (let pos = 0, count = 0; pos + 8 <= data.length && count < 1024; count++) {
    const size = data.readUInt32BE(pos);
    const header = size === 1 ? 16 : 8;
    const length = size === 1 ? Number(data.readBigUInt64BE(pos + 8)) : size || data.length - pos;
    if (length < header || length > data.length - pos) throw new Error('Invalid media container');
    if (data.toString('ascii', pos + 4, pos + 8) === type) matches.push(data.subarray(pos + header, pos + length));
    pos += length;
  }
  return matches;
}

export async function readVideo(file: Blob, limits: VideoLimits) {
  if (!file.size || file.size > limits.maxBytes ||
      !(file.type === 'video/mp4' || (limits.mov && file.type === 'video/quicktime'))) {
    throw new Error('Unsupported video format or size');
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const [movie] = boxes(bytes, 'moov');
  if (!movie || !boxes(bytes, 'mdat').some(data => data.length)) throw new Error('Invalid video');
  for (const track of boxes(movie, 'trak')) {
    const [media] = boxes(track, 'mdia');
    if (!media || boxes(media, 'hdlr')[0]?.toString('ascii', 8, 12) !== 'vide') continue;
    const [header] = boxes(media, 'mdhd');
    const offset = header[0] === 1 ? 20 : 12;
    const ticks = header[0] === 1 ? Number(header.readBigUInt64BE(offset + 4)) : header.readUInt32BE(offset + 4);
    const seconds = ticks / header.readUInt32BE(offset);
    if (limits.fps) {
      const [info] = boxes(media, 'minf');
      const [table] = boxes(info, 'stbl');
      const [samples] = boxes(table, 'stsz');
      if (!samples || Math.abs(samples.readUInt32BE(8) / seconds - limits.fps) > .05) {
        throw new Error('Invalid video frame rate');
      }
    }
    return { seconds, file: { mimeType: file.type, data: bytes.toString('base64') } };
  }
  throw new Error('Missing video track');
}
