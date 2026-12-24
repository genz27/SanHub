import { MAX_STORED_REFERENCE_IMAGES } from '@/lib/media-input';
/* eslint-disable no-console */
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { streamProtectedMedia } from '@/lib/protected-media';
import { getUserById } from '@/lib/db/user-session';
import { byteRange, streamMediaFile } from '@/lib/media-stream';
import { getGenerationMedia } from '@/lib/db/generation-lookup-reads';

const SUPPORTED_MEDIA = /^(?:image\/(?:png|webp|gif|bmp|avif|jpe?g)|video\/(?:mp4|webm|quicktime))$/i;
const MEDIA_CACHE_CONTROL = 'private, no-cache, must-revalidate';
const UNCACHED_RESPONSE_HEADERS = { 'Cache-Control': 'no-store' };

function uncachedResponse(body: string, status: number): NextResponse {
  return new NextResponse(status === 204 ? null : body, {
    status,
    headers: UNCACHED_RESPONSE_HEADERS,
  });
}

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) return uncachedResponse('Unauthorized', 401);
    const { id } = await params;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return uncachedResponse('Not Found', 404);
    const [user, generation] = await Promise.all([getUserById(session.user.id), getGenerationMedia(id)]);
    if (!user || user.disabled) return uncachedResponse('Unauthorized', 401);
    if (!generation) return uncachedResponse('Not Found', 404);
    if (generation.userId !== user.id && user.role !== 'admin') return uncachedResponse('Forbidden', 403);

    const inputRaw = request.nextUrl.searchParams.get('input');
    if (inputRaw !== null) {
      if (!/^\d+$/.test(inputRaw)) return uncachedResponse('Not Found', 404);
      const index = Number(inputRaw);
      if (!Number.isInteger(index) || index < 0 || index >= MAX_STORED_REFERENCE_IMAGES) {
        return uncachedResponse('Not Found', 404);
      }
      return serveReferenceInput(
        request,
        id,
        index,
        generation.referenceImages?.[index],
        request.nextUrl.searchParams.get('download') === '1'
          ? `sanhub-${id}-ref-${index + 1}`
          : undefined
      );
    }
    
    let resultUrl = generation.resultUrl;
    const videoId = generation.videoId;
    const videoChannelId = generation.videoChannelId;
    
    if (!resultUrl) {
      return uncachedResponse('No Content', 204);
    }

    if (resultUrl.startsWith('file:')) return streamMediaFile(request, resultUrl, id);

    const contentId = resultUrl.match(/\/v1\/videos\/([^/]+)\/content/);
    if (contentId || (videoId && !/^(?:https?:|data:|\/cache\/s3\?)/.test(resultUrl))) {
      try {
        const { getVideoContentUrl } = await import('@/lib/sora-content');
        resultUrl = await getVideoContentUrl(videoId || contentId![1], videoChannelId);
      } catch {
        if (contentId) return uncachedResponse('Video temporarily unavailable', 502);
      }
    }
    if (/^https?:\/\//.test(resultUrl) || resultUrl.startsWith('/cache/s3?')) {
      return streamProtectedMedia(request, resultUrl, id, generation.type.includes('video'));
    }

    // 3. Base64 data URL
    const match = resultUrl.match(/^data:([^;]+);base64,(.+)$/);
    
    if (!match) {
      return uncachedResponse('Invalid media format', 400);
    }
    
    const mimeType = match[1];
    const base64Data = match[2];
    const buffer = Buffer.from(base64Data, 'base64');
    if (request.nextUrl.searchParams.get('preview') === '1' && request.nextUrl.searchParams.get('download') !== '1') {
      if (!SUPPORTED_MEDIA.test(mimeType)) {
        return uncachedResponse('Unsupported media', 415);
      }
      if (buffer.length > 24 * 1024 * 1024) return uncachedResponse('Preview unavailable', 413);
      const { localPreview } = await import('@/lib/media-preview');
      return localPreview(buffer, buildMediaETag(id, buffer.length, mimeType));
    }
    
    return createMediaResponse(request, buffer, mimeType, id,
      request.nextUrl.searchParams.get('download') === '1' ? 'sanhub-' + id : undefined);
  } catch (error) {
    console.error('[Media API] Error:', error);
    return uncachedResponse('Internal Server Error', 500);
  }
}

async function serveReferenceAsset(
  request: NextRequest,
  generationId: string,
  index: number,
  cacheKey: string,
  downloadName?: string
): Promise<NextResponse | null> {
  const { getGenerationReferenceAsset } = await import('@/lib/db/generation-reference-assets');
  const asset = await getGenerationReferenceAsset(generationId, index);
  if (!asset) return null;
  return createMediaResponse(request, asset.buffer, asset.mimeType, cacheKey, downloadName);
}

async function serveReferenceInput(
  request: NextRequest,
  generationId: string,
  index: number,
  storedUrl: string | undefined,
  downloadName?: string
): Promise<Response> {
  const cacheKey = `${generationId}-ref-${index}`;

  if (storedUrl?.startsWith('db:')) {
    return (await serveReferenceAsset(request, generationId, index, cacheKey, downloadName))
      || uncachedResponse('Not Found', 404);
  }

  if (storedUrl) {
    const stored = await serveStoredImage(request, storedUrl, cacheKey, downloadName);
    if (stored.status !== 404) return stored;
  }

  const fromDb = await serveReferenceAsset(request, generationId, index, cacheKey, downloadName);
  if (fromDb) return fromDb;

  const { readConventionReferenceFile } = await import('@/lib/media-read');
  const local = await readConventionReferenceFile(generationId, index);
  if (!local) {
    return uncachedResponse('Not Found', 404);
  }
  return createMediaResponse(request, local.buffer, local.mimeType, cacheKey, downloadName);
}

async function serveStoredImage(
  request: NextRequest,
  storedUrl: string,
  cacheKey: string,
  downloadName?: string
): Promise<Response> {

  if (storedUrl.startsWith('file:')) {
    const { readMediaFile } = await import('@/lib/media-read');
    const file = await readMediaFile(storedUrl);
    if (!file) {
      return uncachedResponse('File not found', 404);
    }
    return createMediaResponse(request, file.buffer, file.mimeType, cacheKey, downloadName);
  }

  if (/^https?:\/\//.test(storedUrl) || storedUrl.startsWith('/cache/s3?')) {
    return streamProtectedMedia(request, storedUrl, cacheKey, false);
  }

  const match = storedUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    return uncachedResponse('Invalid media format', 400);
  }
  return createMediaResponse(
    request,
    Buffer.from(match[2], 'base64'),
    match[1],
    cacheKey,
    downloadName
  );
}

function buildMediaETag(cacheKey: string, contentLength: number, contentType: string): string {
  return `"${encodeURIComponent(cacheKey)}-${contentLength}-${encodeURIComponent(contentType)}"`;
}

function requestMatchesETag(request: NextRequest, etag: string): boolean {
  const value = request.headers.get('if-none-match');
  if (!value) return false;

  return value
    .split(',')
    .some((candidate) => candidate.trim() === etag || candidate.trim() === '*');
}

// 创建媒体响应
function createMediaResponse(
  request: NextRequest,
  buffer: Buffer,
  contentType: string,
  cacheKey: string,
  downloadName?: string
): NextResponse {
  if (!SUPPORTED_MEDIA.test(contentType)) {
    return uncachedResponse('Unsupported media', 415);
  }
  const etag = buildMediaETag(cacheKey, buffer.length, contentType);
  const extension = contentType.split('/')[1]?.split('+')[0] || 'bin';

  const headers: HeadersInit = {
    'Content-Type': contentType,
    'Cache-Control': MEDIA_CACHE_CONTROL,
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Cookie',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...(downloadName
      ? { 'Content-Disposition': `attachment; filename="${downloadName}.${extension}"` }
      : {}),
  };

  if (requestMatchesETag(request, etag)) {
    return new NextResponse(null, {
      status: 304,
      headers,
    });
  }
  
  const condition = request.headers.get('if-range');
  const range = condition && condition !== etag ? null : byteRange(request.headers.get('range'), buffer.length);
  if (range === false) {
    return new NextResponse(null, { status: 416, headers: { 'Content-Range': 'bytes */' + buffer.length } });
  }
  const data = range ? buffer.subarray(range.start, range.end + 1) : buffer;
  return new NextResponse(new Uint8Array(data), {
    status: range ? 206 : 200,
    headers: {
      ...headers,
      'Accept-Ranges': 'bytes',
      'Content-Length': data.length.toString(),
      ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${buffer.length}` } : {}),
    },
  });
}
