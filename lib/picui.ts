import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ImageBucketConfig } from '@/types';
import { getImageStorageConfig } from './db/system-config-image-storage';
import { fetchWithRetry } from './http-retry';
import { createR2Preview } from './r2-preview';
import { getS3Client, loadS3Sdk } from './s3-cache';
import { LOCAL_STORAGE_ID } from './storage-presets';
import { loadUndici } from './undici-http';

type UploadPayload = {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  objectKey: string;
};

type UploadOptions = {
  publicBaseUrl?: string;
};

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'video/mp4': 'mp4',
  'video/mpeg': 'mpeg',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
};

export interface PicUIUploadResponse {
  status: boolean;
  message: string;
  data?: {
    links?: {
      url?: string;
    };
  };
}

function normalizeSegment(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

function buildObjectKey(bucket: ImageBucketConfig, filename: string): string {
  const normalizedFilename = normalizeSegment(filename).split('/').pop() || filename;
  const prefix = normalizeSegment(bucket.pathPrefix || '');
  return prefix ? `${prefix}/${normalizedFilename}` : normalizedFilename;
}

function getExtensionForMime(mimeType: string): string {
  return EXTENSION_BY_MIME[mimeType.toLowerCase().split(';')[0]?.trim() || ''] || 'bin';
}

function ensureFilenameExtension(filename: string, extension: string): string {
  const trimmed = normalizeSegment(filename).split('/').pop() || `media_${Date.now()}.${extension}`;
  if (/\.[a-z0-9]{2,5}$/i.test(trimmed)) return trimmed;
  return `${trimmed}.${extension}`;
}

function buildUploadPayloadFromBuffer(
  buffer: Buffer,
  mimeType: string,
  filename: string | undefined,
  bucket: ImageBucketConfig
): UploadPayload {
  const normalizedMimeType = mimeType.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream';
  const extension = getExtensionForMime(normalizedMimeType);
  const safeFilename = ensureFilenameExtension(filename?.trim() || `media_${Date.now()}`, extension);
  return {
    buffer,
    filename: safeFilename,
    mimeType: normalizedMimeType,
    objectKey: buildObjectKey(bucket, safeFilename),
  };
}

export async function resolveDefaultImageBucket(): Promise<ImageBucketConfig | null> {
  const { buckets, defaultBucketId } = await getImageStorageConfig();
  if (!defaultBucketId || defaultBucketId === LOCAL_STORAGE_ID) return null;
  return buckets.find((bucket) => bucket.enabled && bucket.id === defaultBucketId) || null;
}

async function uploadToPicuiBucket(
  bucket: ImageBucketConfig,
  payload: UploadPayload
): Promise<string | null> {
  if (!bucket.baseUrl || !bucket.apiKey) return null;

  const { fetch: undiciFetch, File, FormData } = await loadUndici();
  const buildFormData = () => {
    const formData = new FormData();
    formData.append('file', new File([payload.buffer], payload.filename, { type: payload.mimeType }));
    formData.append('permission', '1');
    return formData;
  };

  const apiUrl = `${bucket.baseUrl.replace(/\/$/, '')}/upload`;
  const response = await fetchWithRetry(undiciFetch, apiUrl, () => ({
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bucket.apiKey}`,
      Accept: 'application/json',
    },
    body: buildFormData(),
  }));

  const data = (await response.json()) as PicUIUploadResponse;
  if (!response.ok || !data.status) {
    console.error('[ImageBucket] PicUI upload failed', response.status);
    return null;
  }

  return data.data?.links?.url || null;
}

function buildS3CacheUrl(bucket: ImageBucketConfig, objectKey: string): string {
  const params = new URLSearchParams({ key: objectKey, bucket: bucket.id });
  return `/cache/s3?${params.toString()}`;
}

async function putS3Object(
  bucket: ImageBucketConfig,
  body: Buffer | Readable,
  length: number,
  mimeType: string,
  objectKey: string,
  signal?: AbortSignal
): Promise<string> {
  if (bucket.provider !== 's3-compatible' || !bucket.baseUrl || !bucket.apiKey ||
      !bucket.secretKey || !bucket.bucketName) {
    throw new Error('S3 storage is not configured');
  }

  const [{ PutObjectCommand }, client] = await Promise.all([
    loadS3Sdk(),
    getS3Client(bucket),
  ]);
  await client.send(
    new PutObjectCommand({
      Bucket: bucket.bucketName,
      Key: objectKey,
      Body: body,
      ContentLength: length,
      ContentType: mimeType,
      CacheControl: 'private, no-cache',
    }),
    { abortSignal: signal }
  );

  return buildS3CacheUrl(bucket, objectKey);
}

export async function uploadStreamToImageBucket(
  readable: Readable,
  length: number,
  mimeType: string,
  filename: string
): Promise<string> {
  if (!Number.isSafeInteger(length) || length <= 0) {
    readable.destroy();
    throw new Error('Invalid upload length');
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  let preview: Awaited<ReturnType<typeof createR2Preview>>;
  let remaining = length;
  const checked = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      remaining -= chunk.byteLength;
      if (remaining < 0) return done(new Error('Upload exceeds content length'));
      if (!preview) return done(null, chunk);
      preview.write(chunk).then(() => done(null, chunk), done);
    },
    flush(done) {
      done(remaining === 0 ? null : new Error('Incomplete upload'));
    },
  });

  // The source can fail while waiting for the bucket or a preview slot.
  readable.once('error', abort);
  try {
    const bucket = await resolveDefaultImageBucket();
    if (!bucket || bucket.provider !== 's3-compatible') throw new Error('No S3 bucket selected');
    const type = mimeType.split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    const key = buildObjectKey(bucket, ensureFilenameExtension(filename, getExtensionForMime(type)));
    preview = await createR2Preview(bucket, key, type, length, undefined, controller.signal);
    controller.signal.throwIfAborted();
    const [, url] = await Promise.all([
      pipeline(readable, checked),
      putS3Object(bucket, checked, length, type, key, controller.signal),
    ]);
    await preview?.publish(putS3Object);
    return url;
  } catch {
    controller.abort();
    readable.destroy();
    checked.destroy();
    throw new Error('Failed to upload media stream');
  } finally {
    readable.off('error', abort);
    await preview?.dispose();
  }
}

async function uploadPayloadToBucket(
  bucket: ImageBucketConfig,
  payload: UploadPayload
): Promise<string | null> {
  if (bucket.provider === 's3-compatible') {
    const { buffer, mimeType, objectKey } = payload;
    const url = await putS3Object(bucket, buffer, buffer.length, mimeType, objectKey);
    const preview = await createR2Preview(bucket, objectKey, mimeType, buffer.length, buffer);
    try {
      await preview?.publish(putS3Object);
    } finally {
      await preview?.dispose();
    }
    return url;
  }

  if (!payload.mimeType.startsWith('image/')) {
    return null;
  }

  return await uploadToPicuiBucket(bucket, payload);
}

export async function uploadToImageBucket(
  base64Data: string,
  filename?: string,
  _options?: UploadOptions
): Promise<string | null> {
  const bucket = await resolveDefaultImageBucket();
  if (!bucket) return null;

  const header = /^data:([^;,]+);base64,/i.exec(base64Data);
  if (base64Data.startsWith('data:') && !header) return null;
  const mimeType = header?.[1] || 'image/jpeg';
  const buffer = Buffer.from(base64Data.slice(header?.[0].length ?? 0), 'base64');
  return putBuffer(bucket, buffer, mimeType, filename);
}

async function putBuffer(bucket: ImageBucketConfig, buffer: Buffer, mimeType: string, filename?: string) {
  if (!buffer.length) return null;
  try {
    return await uploadPayloadToBucket(bucket, buildUploadPayloadFromBuffer(buffer, mimeType, filename, bucket));
  } catch {
    console.error('[ImageBucket] Upload failed');
    return null;
  }
}

export async function uploadBufferToImageBucket(
  buffer: Buffer,
  mimeType: string,
  filename?: string,
  _options?: UploadOptions
): Promise<string | null> {
  const bucket = await resolveDefaultImageBucket();
  return bucket ? putBuffer(bucket, buffer, mimeType, filename) : null;
}

export async function uploadToPicUI(
  base64Data: string,
  filename?: string,
  options?: UploadOptions
): Promise<string | null> {
  return uploadToImageBucket(base64Data, filename, options);
}

export async function uploadImageOrKeepBase64(
  base64Data: string,
  filename?: string,
  options?: UploadOptions
): Promise<string> {
  const url = await uploadToImageBucket(base64Data, filename, options);
  return url || base64Data;
}

