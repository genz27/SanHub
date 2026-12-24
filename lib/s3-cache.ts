import type { ImageBucketConfig } from '@/types';
import { getImageStorageConfig } from './db/system-config-image-storage';

type S3Sdk = typeof import('@aws-sdk/client-s3');
type S3ClientInstance = InstanceType<S3Sdk['S3Client']>;

let s3SdkPromise: Promise<S3Sdk> | null = null;
const s3Clients = new Map<string, S3ClientInstance>();

export function loadS3Sdk(): Promise<S3Sdk> {
  if (!s3SdkPromise) {
    s3SdkPromise = import('@aws-sdk/client-s3');
  }
  return s3SdkPromise;
}

function normalizeSegment(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

function normalizeS3ObjectKey(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((segment) => segment && segment !== '.' && segment !== '..')
    .join('/');
}

function isS3CacheKeyAllowed(bucket: ImageBucketConfig, objectKey: string): boolean {
  const normalizedKey = normalizeS3ObjectKey(objectKey);
  if (!normalizedKey) return false;

  const prefix = normalizeSegment(bucket.pathPrefix || '');
  if (!prefix) return true;
  return normalizedKey !== prefix && normalizedKey.startsWith(`${prefix}/`);
}

async function resolveS3CacheBucket(bucketId?: string): Promise<ImageBucketConfig | null> {
  const imageStorage = await getImageStorageConfig();
  const buckets = (imageStorage.buckets || []).filter(
    (bucket) => bucket.enabled && bucket.provider === 's3-compatible'
  );

  if (bucketId) {
    return buckets.find((bucket) => bucket.id === bucketId) || null;
  }

  if (imageStorage.defaultBucketId) {
    const defaultBucket = buckets.find((bucket) => bucket.id === imageStorage.defaultBucketId);
    if (defaultBucket) return defaultBucket;
  }

  return buckets[0] || null;
}

export async function getS3Client(bucket: ImageBucketConfig): Promise<S3ClientInstance> {
  const cacheKey = [
    bucket.id,
    bucket.baseUrl,
    bucket.region,
    bucket.apiKey,
    bucket.secretKey,
    bucket.forcePathStyle,
  ].join('|');

  const cached = s3Clients.get(cacheKey);
  if (cached) return cached;

  const { S3Client } = await loadS3Sdk();
  const existing = s3Clients.get(cacheKey);
  if (existing) return existing;
  const client = new S3Client({
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 6000, requestTimeout: 120000, httpsAgent: { maxSockets: 16 } },
    region: bucket.region || 'us-east-1',
    endpoint: bucket.baseUrl,
    forcePathStyle: bucket.forcePathStyle !== false,
    credentials: {
      accessKeyId: bucket.apiKey,
      secretAccessKey: bucket.secretKey || '',
    },
  });

  if (s3Clients.size >= 16) s3Clients.delete(s3Clients.keys().next().value!);
  s3Clients.set(cacheKey, client);
  return client;
}

export function bucketPointer(value: string, id: string) {
  if (!value.startsWith('/cache/s3?') && !/^https?:\/\/[^/]+\/cache\/s3\?/.test(value)) return null;
  const params = new URL(value, 'https://sanhub.invalid').searchParams;
  const key = params.get('key') || '';
  const bucket = params.get('bucket') || '';
  const name = key.split('/').at(-1) || '';
  if (!bucket || !key || key !== normalizeS3ObjectKey(key) || !id ||
      !(name.startsWith(id + '.') || name.startsWith(id + '-'))) return null;
  return { key, bucket };
}

export async function resolveObjectBucket(pointer: { key: string; bucket: string }) {
  const bucket = await resolveS3CacheBucket(pointer.bucket);
  if (!bucket || !isS3CacheKeyAllowed(bucket, pointer.key)) throw new Error('Unavailable bucket');
  return bucket;
}

export async function fetchBucketObject(pointer: { key: string; bucket: string }, request: Request) {
  const bucket = await resolveObjectBucket(pointer);
  const [{ GetObjectCommand, HeadObjectCommand }, client] = await Promise.all([loadS3Sdk(), getS3Client(bucket)]);
  const options = { abortSignal: request.signal };
  const input = { Bucket: bucket.bucketName, Key: pointer.key };
  let range = request.headers.get('range') || undefined;
  const condition = request.headers.get('if-range');
  if (range && condition) {
    const head = await client.send(new HeadObjectCommand(input), options);
    if (!head.ETag || head.ETag !== condition) range = undefined;
  }
  const params = { ...input, Range: range, IfNoneMatch: request.headers.get('if-none-match') || undefined };
  const result = request.method === 'HEAD'
    ? await client.send(new HeadObjectCommand(params), options)
    : await client.send(new GetObjectCommand(params), options);
  const headers = new Headers({ 'Content-Type': result.ContentType || 'application/octet-stream' });
  headers.set('Accept-Ranges', 'bytes');
  if (result.ETag) headers.set('ETag', result.ETag);
  if (result.ContentRange) headers.set('Content-Range', result.ContentRange);
  if (result.ContentLength !== undefined) headers.set('Content-Length', String(result.ContentLength));
  const body = 'Body' in result ? (result.Body as { transformToWebStream(): ReadableStream }).transformToWebStream() : null;
  return new Response(body, { status: result.ContentRange ? 206 : 200, headers });
}
