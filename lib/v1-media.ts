import type { NextRequest } from 'next/server';
import type { Generation } from '@/types';
import { getSafeImageModels } from './db/image-catalog';
import { getSafeVideoModels } from './db/video-catalog';
import { getGenerationMedia, getGenerationStatus } from './db/generation-lookup-reads';
import { streamMediaFile } from './media-stream';
import { buildErrorResponse, extractBearerToken, isAuthorized, parseDataUrl } from './v1';

// This service credential has its own history, separate from every web account.
export const SERVICE_OWNER = 'service:v1';

export function requireApiKey(request: NextRequest) {
  if (!isAuthorized(extractBearerToken(request))) {
    return buildErrorResponse('Unauthorized', 401, 'authentication_error');
  }
}

export async function serviceModels() {
  const [images, videos] = await Promise.all([getSafeImageModels(true), getSafeVideoModels(true)]);
  const models = [
    ...images.map(model => ({ ...model, kind: 'image' as const })),
    ...videos.map(model => ({ ...model, kind: 'video' as const })),
  ];
  const seen = new Set(models.map(model => model.id));
  const duplicates = new Set<string>();
  for (const { apiModel } of models) {
    if (!apiModel) continue;
    if (seen.has(apiModel)) duplicates.add(apiModel);
    seen.add(apiModel);
  }
  return models.map(model => ({
    ...model, publicId: model.apiModel && !duplicates.has(model.apiModel) ? model.apiModel : model.id,
  }));
}

export async function serviceVideo(id: string) {
  const generation = await getGenerationStatus(id);
  return generation?.userId === SERVICE_OWNER && generation.type === 'sora-video' ? generation : null;
}

export function videoStatus(generation: Generation) {
  const { id, status, params, createdAt, updatedAt } = generation;
  return {
    id, object: 'video', model: params.model, created_at: Math.floor(createdAt / 1000),
    status: status === 'pending' ? 'queued' : status === 'processing' ? 'in_progress' : status,
    progress: status === 'completed' ? 100 : params.progress || 0,
    completed_at: status === 'completed' ? Math.floor(updatedAt / 1000) : undefined,
    error: status === 'failed' ? { code: 'generation_failed', message: generation.errorMessage || 'Video generation failed' } : undefined,
  };
}

export async function serviceContent(request: NextRequest, id: string, video: boolean) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const media = await getGenerationMedia(id);
  if (!media || media.userId !== SERVICE_OWNER || (media.type === 'sora-video') !== video) {
    return buildErrorResponse('Media not found', 404);
  }
  const url = media.resultUrl;
  if (!url) return buildErrorResponse('Media not ready', 409);
  if (url.startsWith('file:')) {
    const response = await streamMediaFile(request, url, id);
    response.headers.set('Vary', 'Authorization');
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
  if (/^https?:\/\//i.test(url) || url.startsWith('/cache/s3?')) {
    const { streamProtectedMedia } = await import('./protected-media');
    return streamProtectedMedia(request, url, id, video, 'service');
  }
  const parsed = parseDataUrl(url);
  if (!parsed || !parsed.mimeType.startsWith(video ? 'video/' : 'image/')) {
    return buildErrorResponse('Invalid media', 502, 'server_error');
  }
  return new Response(Buffer.from(parsed.data, 'base64'), {
    headers: { 'Content-Type': parsed.mimeType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
