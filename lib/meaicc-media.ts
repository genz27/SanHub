import { randomUUID } from 'node:crypto';
import type { SoraGenerateRequest } from '@/types';
import { imageBytes } from './native-api';
import { ProviderError } from './provider-error';
import { bucketPointer, getS3Client, loadS3Sdk } from './s3-cache';

type Media = {
  type: 'first_frame' | 'last_frame' | 'reference_image' | 'reference_voice' | 'reference_video';
  url: string;
};
export type StoredImages = { generationId: string; pointers: string[] };

const extensions: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'video/mp4': 'mp4', 'video/quicktime': 'mov',
};

function storageError(message: string) {
  return new ProviderError({ provider: 'meaicc', kind: 'video', stage: 'submit', secrets: [] }, message);
}

// Check availability before admission and again at dispatch. Never use the
// request origin, account cookies or a client-supplied URL for upstream reads.
export async function meaiccBucket() {
  const { resolveDefaultImageBucket } = await import('./picui');
  const bucket = await resolveDefaultImageBucket().catch(() => null);
  if (bucket?.provider === 's3-compatible' && bucket.apiKey && bucket.secretKey && bucket.bucketName &&
      URL.canParse(bucket.baseUrl)) {
    const endpoint = new URL(bucket.baseUrl);
    if (endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password &&
        !endpoint.search && !endpoint.hash && !bucket.pathPrefix?.split(/[\\/]/).some(s => s === '.' || s === '..')) {
      return bucket;
    }
  }
  throw storageError('参考素材需要可通过 HTTPS 访问的默认 R2 / S3 存储桶');
}

export async function withMeaiccMedia<T>(
  request: SoraGenerateRequest, stored: StoredImages | undefined, use: (media: Media[]) => Promise<T>
): Promise<T> {
  const { files = [], referenceVideos = [], referenceAudios = [], frameMode = 'reference' } = request;
  if (!files.length && !referenceVideos.length && !referenceAudios.length) return use([]);
  const bucket = await meaiccBucket();
  const [client, { PutObjectCommand, GetObjectCommand, DeleteObjectCommand }, { getSignedUrl }] = await Promise.all([
    getS3Client(bucket), loadS3Sdk(), import('@aws-sdk/s3-request-presigner'),
  ]);
  const root = (bucket.pathPrefix || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const prefix = root ? root + '/' : '';
  const temporary: string[] = [];
  const keys: { type: Media['type']; key: string }[] = [];
  const object = (Key: string) => ({ Bucket: bucket.bucketName, Key });

  async function stage(file: { mimeType: string; data: string }, type: Media['type'], index?: number) {
    const ext = extensions[file.mimeType];
    if (!ext) throw new Error('Invalid reference type');
    if (stored && index !== undefined && stored.pointers[index]) {
      const id = stored.generationId + '-ref-' + index;
      const pointer = bucketPointer(stored.pointers[index], id);
      // Reuse only the exact image just persisted by runVideo, never a user-selected key.
      if (pointer?.bucket === bucket.id && pointer.key === prefix + id + '.' + ext) {
        keys.push({ key: pointer.key, type });
        return;
      }
    }
    const key = prefix + 'meaicc-input/' + randomUUID() + '.' + ext;
    const bytes = Buffer.from(imageBytes(file), 'base64');
    temporary.push(key);
    await client.send(new PutObjectCommand({
      ...object(key), Body: bytes, ContentLength: bytes.length, ContentType: file.mimeType,
      CacheControl: 'private, no-store',
    }));
    keys.push({ key, type });
  }

  try {
    let media;
    try {
      // Stage one buffer at a time, then sign all assets with the same lifetime.
      for (let i = 0; i < files.length; i++) {
        await stage(files[i], frameMode === 'reference' ? 'reference_image' : i ? 'last_frame' : 'first_frame', i);
      }
      for (const file of referenceAudios) await stage(file, 'reference_voice');
      for (const file of referenceVideos) await stage(file, 'reference_video');
      media = await Promise.all(keys.map(async ({ type, key }) => ({
        type, url: await getSignedUrl(client, new GetObjectCommand(object(key)), { expiresIn: 1800 }),
      })));
    } catch {
      throw storageError('无法上传或签发参考素材，请检查存储桶权限');
    }
    return await use(media);
  } finally {
    // Only random staging keys enter this list. History and originals are retained.
    const cleanup = AbortSignal.timeout(10_000);
    const removed = await Promise.allSettled(temporary.map(key =>
      client.send(new DeleteObjectCommand(object(key)), { abortSignal: cleanup })));
    const failed = removed.filter(item => item.status === 'rejected').length;
    if (failed) console.warn('[Meaicc] Temporary media cleanup failed', failed);
  }
}
