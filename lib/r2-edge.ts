import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ImageBucketConfig } from '@/types';
import { resolveObjectBucket } from './s3-cache';

export function isEdgeBucket(bucket: ImageBucketConfig): boolean {
  const { R2_EDGE_ACCOUNT_ID: account, R2_EDGE_BUCKET: name, R2_EDGE_SECRET: secret } = process.env;
  return !!(account && /^[a-f0-9]{32}$/.test(account) && name && secret && secret.length >= 32 &&
    bucket.enabled && bucket.provider === 's3-compatible' && bucket.bucketName === name &&
    bucket.baseUrl.replace(/\/+$/, '') === `https://${account}.r2.cloudflarestorage.com`);
}

// Only called after account or API authorization and generation-to-key validation.
// A nonce binds each private, bodyless response to a single Worker subrequest.
export async function edgeMediaResponse(
  request: Request, pointer: { bucket: string; key: string }, id: string, video: boolean, service: boolean
): Promise<Response | null> {
  const { R2_EDGE_ACCOUNT_ID, R2_EDGE_BUCKET, R2_EDGE_SECRET: secret } = process.env;
  if (!R2_EDGE_ACCOUNT_ID && !R2_EDGE_BUCKET && !secret) return null;
  const bucket = await resolveObjectBucket(pointer);
  const headers = new Headers({ 'Cache-Control': 'private, no-store' });
  const unavailable = () => new Response(null, { status: 503, headers });
  if (!isEdgeBucket(bucket) || !secret) {
    // Keep unrelated S3 stores working, but never proxy a misconfigured R2 binding.
    return bucket.preset === 'r2' || /\.r2\.cloudflarestorage\.com\/?$/i.test(bucket.baseUrl)
      ? unavailable() : null;
  }

  const challenge = request.headers.get('x-sanhub-edge') || '';
  const match = /^(\d{13}\.[a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(challenge);
  if (!match || Math.abs(Date.now() - Number(match[1].slice(0, 13))) > 60000) return unavailable();
  const { pathname, searchParams } = new URL(request.url);
  const sign = (message: string) => createHmac('sha256', secret).update(message).digest();
  if (!timingSafeEqual(sign(`request\n${match[1]}\n${pathname}`), Buffer.from(match[2], 'hex'))) {
    return unavailable();
  }

  const download = searchParams.get('download') === '1';
  const preview = !service && !download && !searchParams.has('input') && searchParams.get('preview') === '1';
  const asset = Buffer.from(JSON.stringify({
    bucket: bucket.bucketName, key: pointer.key, id, video, preview, download, service,
  })).toString('base64url');
  const signature = sign(`asset\n${match[1]}\n${asset}`).toString('hex');
  headers.set('X-SanHub-Asset', `${asset}.${signature}`);
  return new Response(null, { status: 204, headers });
}
