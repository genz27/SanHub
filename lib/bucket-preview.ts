import { createHash } from 'node:crypto';
import { pending, posters, sources, type BucketFrame } from './bucket-cache';
import { extractFrame } from './media-preview';
import { byteRange } from './media-stream';
import { readResponseBuffer } from './safe-fetch';
import { fetchBucketObject, resolveObjectBucket } from './s3-cache';

type Pointer = { key: string; bucket: string };
const MiB = 1024 * 1024;
const maxSource = 24 * MiB;
const waiting: Array<() => void> = [];
let running = 0;

async function readSource(pointer: Pointer, video: boolean, prefix: boolean) {
  // Never pass client ranges, validators, cookies or download options to the decoder.
  const request = new Request('https://sanhub.invalid/', {
    headers: prefix ? { Range: 'bytes=0-1048575' } : {}, signal: AbortSignal.timeout(15000),
  });
  const response = await fetchBucketObject(pointer, request);
  const range = response.headers.get('content-range')?.match(/^bytes 0-(\d+)\/(\d+)$/);
  let type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!type || type === 'application/octet-stream') type = video ? 'video/mp4' : 'image/jpeg';
  const validType = video ? /^video\/(mp4|webm|quicktime)$/ : /^image\/(png|jpe?g|webp|gif|avif|bmp)$/;
  if (!(response.status === 200 || (response.status === 206 && prefix && range)) || !validType.test(type)) {
    await response.body?.cancel();
    throw new Error('Invalid preview source');
  }
  const bytes = await readResponseBuffer(response, range ? MiB : maxSource);
  const length = range ? Number(range[2]) : bytes.length;
  if (!bytes.length || !Number.isSafeInteger(length) || length < bytes.length ||
      (range && Number(range[1]) + 1 !== bytes.length) ||
      (response.headers.has('content-length') && Number(response.headers.get('content-length')) !== bytes.length)) {
    throw new Error('Incomplete preview source');
  }
  return { bytes, type, length, etag: response.headers.get('etag') || '' };
}

async function makePoster(pointer: Pointer, video: boolean, scope: string) {
  if (running >= 4) await new Promise<void>(resolve => waiting.push(resolve));
  else running++;
  try {
    let source = await readSource(pointer, video, video);
    let bytes: Buffer;
    try {
      bytes = await extractFrame(source.bytes);
    } catch (error) {
      // Some MP4 files keep their sample tables at the end and require seeking.
      if (!video || source.length > maxSource) throw error;
      if (source.length > source.bytes.length) source = await readSource(pointer, true, false);
      bytes = await extractFrame(source.bytes, true);
    }
    const etag = '"' + createHash('sha256').update(bytes).digest('hex') + '"';
    const frame = { scope, bytes, type: 'image/jpeg', etag, length: bytes.length };
    return { frame, source };
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function respond(request: Request, headers: Headers, frame: BucketFrame, preview: boolean) {
  const { etag, type, length, bytes } = frame;
  headers.set('Content-Type', type);
  headers.set('ETag', etag);
  headers.set('Accept-Ranges', 'bytes');
  const tags = request.headers.get('if-none-match')?.split(',').map(value => value.trim().replace(/^W\//, ''));
  if (tags?.includes(etag) || tags?.includes('*')) return new Response(null, { status: 304, headers });
  const condition = request.headers.get('if-range');
  const range = condition && condition !== etag ? null : byteRange(request.headers.get('range'), length);
  if (range === false) {
    headers.set('Content-Range', 'bytes */' + length);
    return new Response(null, { status: 416, headers });
  }
  // Never present the cached prefix as a complete file or shorten an open-ended request.
  if (!preview && bytes.length < length && (!range || range.end >= bytes.length)) return;
  if (range) headers.set('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + length);
  const output = range ? bytes.subarray(range.start, range.end + 1) : bytes;
  headers.set('Content-Length', String(output.length));
  return new Response(request.method === 'HEAD' ? null : new Uint8Array(output), { status: range ? 206 : 200, headers });
}

// Called after ownership checks. A disabled or reconfigured bucket cannot use a previous entry.
export async function bucketMedia(request: Request, pointer: Pointer, id: string, video: boolean, base: Headers) {
  const query = new URL(request.url).searchParams;
  if (query.has('input') || query.get('download') === '1') return;
  const bucket = await resolveObjectBucket(pointer);
  const scope = createHash('sha256').update(JSON.stringify([bucket, pointer.key, video])).digest('hex');
  const headers = new Headers(base);
  if (query.get('preview') !== '1') {
    const source = sources.get(id, scope);
    if (!source) return;
    headers.set('X-SanHub-Media', 'HIT');
    return respond(request, headers, source, false);
  }
  const cached = posters.get(id, scope);
  if (cached) {
    headers.set('X-SanHub-Preview', 'HIT');
    return respond(request, headers, cached, true);
  }
  const existing = pending.get(id);
  let work = existing?.scope === scope ? existing.work : undefined;
  headers.set('X-SanHub-Preview', work ? 'COALESCED' : 'MISS');
  if (!work) {
    if (pending.size >= 48) {
      headers.set('Retry-After', '2');
      return new Response(null, { status: 503, headers });
    }
    const job = makePoster(pointer, video, scope).then(({ frame, source }) => {
      if (pending.get(id)?.work === job) {
        posters.put(id, frame);
        if (source.etag && source.bytes.length <= 4 * MiB) sources.put(id, { ...source, scope });
      }
      return frame;
    }).finally(() => {
      if (pending.get(id)?.work === job) pending.delete(id);
    });
    pending.set(id, { scope, work: job });
    work = job;
  }
  try {
    return respond(request, headers, await work, true);
  } catch {
    return new Response(null, { status: 502, headers });
  }
}
