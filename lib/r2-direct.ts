import { getImageStorageConfig } from './db/system-config-image-storage';
import { MAX_STORED_REFERENCE_IMAGES } from './media-input';
import { isEdgeBucket } from './r2-edge';
import { bucketPointer, getS3Client } from './s3-cache';

type Variant = 'original' | 'preview' | 'download';
const expiresIn = 900;
const mediaId = /^([a-zA-Z0-9_-]{1,128}?)(?:-ref-(0|[1-9]\d?))?$/;
const unsafeKey = new RegExp('[\\p{Cc}\\p{Cf}\\uFFFD]|%(?:00|0a|0d|2f|5c)', 'iu');
const image = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;
const video = /\.(mp4|webm|mov|mpeg)$/i;

// Only accept the private pointer from an authorized database row. Never use a
// client URL, endpoint, bucket, request header or supplied filename for signing.
function mediaPointer(value: string, id: string, variant: Variant) {
  if (typeof value !== 'string' || value.length > 4096 || typeof id !== 'string' ||
      !value.startsWith('/cache/s3?') || /[#\r\n\t]/.test(value) ||
      new URLSearchParams(value.slice('/cache/s3?'.length)).size !== 2 ||
      !['original', 'preview', 'download'].includes(variant)) return;
  const match = mediaId.exec(id);
  if (!match || /-ref-/i.test(match[1])) return;
  const reference = match[2] !== undefined;
  if (reference && (Number(match[2]) >= MAX_STORED_REFERENCE_IMAGES || variant === 'preview')) return;

  const pointer = bucketPointer(value, id);
  if (!pointer || unsafeKey.test(pointer.key)) return;
  const filename = pointer.key.slice(pointer.key.lastIndexOf('/') + 1);
  const suffix = filename.slice(id.length);
  if (/^-ref-/i.test(suffix) || /\.preview\.jpg$/i.test(filename)) return;
  const extension = (image.exec(filename) || (reference ? null : video.exec(filename)))?.[1];
  if (!extension || ((reference || suffix.startsWith('.')) && suffix !== '.' + extension)) return;
  return { ...pointer, filename, extension: extension.toLowerCase() };
}

export async function createR2Signer() {
  if (!process.env.R2_EDGE_ACCOUNT_ID || !process.env.R2_EDGE_BUCKET || !process.env.R2_EDGE_SECRET) return null;
  const { buckets } = await getImageStorageConfig();
  if (new Set(buckets.map(bucket => bucket.id)).size !== buckets.length) return null;
  const eligible = buckets.filter(bucket => isEdgeBucket(bucket) && bucket.apiKey && bucket.secretKey &&
    bucket.bucketName && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket.bucketName));
  if (!eligible.length) return null;

  // Reuse the SDK presigner across the page instead of resolving the S3 command
  // middleware stack for every tile. The endpoint is fixed by isEdgeBucket.
  const [{ S3RequestPresigner }, { formatUrl }, { escapeUriPath }] = await Promise.all([
    import('@aws-sdk/s3-request-presigner'), import('@aws-sdk/util-format-url'), import('@smithy/util-uri-escape'),
  ]);
  const targets = new Map(await Promise.all(eligible.map(async bucket => {
    const client = await getS3Client({ ...bucket, region: 'auto', forcePathStyle: true });
    const prefix = (bucket.pathPrefix || '').replace(/^\/+|\/+$/g, '');
    return [bucket.id, {
      hostname: new URL(bucket.baseUrl).hostname, bucket: bucket.bucketName,
      prefix: prefix ? prefix + '/' : '', signer: new S3RequestPresigner(client.config),
    }] as const;
  })));
  const signingDate = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const expiresAt = signingDate.getTime() + expiresIn * 1000;

  async function sign(value: string, id: string, variant: Variant): Promise<string | null> {
    if (Date.now() >= expiresAt) return null;
    const pointer = mediaPointer(value, id, variant);
    if (!pointer) return null;
    const target = targets.get(pointer.bucket);
    if (!target || pointer.key !== target.prefix + pointer.filename) return null;
    const key = variant === 'preview' ? pointer.key + '.preview.jpg' : pointer.key;
    if (Buffer.byteLength(key) > 1024) return null;
    const query: Record<string, string> = { 'x-id': 'GetObject' };
    if (variant === 'download') {
      query['response-content-disposition'] = 'attachment; filename="sanhub-' + id + '.' + pointer.extension + '"';
    }
    try {
      const request = await target.signer.presign({
        method: 'GET', protocol: 'https:', hostname: target.hostname,
        path: '/' + target.bucket + '/' + escapeUriPath(key), headers: {}, query,
      }, { signingDate, expiresIn });
      return formatUrl(request);
    } catch {
      return null;
    }
  }
  return { expiresAt, sign };
}
