import type { Generation } from '@/types';

export type ReusableImageReference = {
  generationId: string;
  sourceUrl: string;
  previewUrl: string;
  prompt: string;
};

export function isVideoGenerationType(type?: string): boolean {
  return Boolean(type && type.includes('video'));
}

export function isImageGenerationType(type?: string): boolean {
  return Boolean(type && !isVideoGenerationType(type) && type.endsWith('-image'));
}

export function stableMediaPath(id: string) {
  return '/api/media/' + encodeURIComponent(id);
}

export function buildReusableImageReference(
  generation: Pick<Generation, 'id' | 'type' | 'prompt'> & Partial<Pick<Generation, 'resultUrl'>>
): ReusableImageReference | null {
  if (!isImageGenerationType(generation.type)) {
    return null;
  }

  return buildReusableImageReferenceFromId(generation.id, generation.prompt || '', generation.resultUrl);
}

export function generationReferenceImageUrls(
  generation: Pick<Generation, 'id'> & { params?: Generation['params'] }
): string[] {
  const { referenceImages, sourceGenerationId, sourceImageUrl, mediaExpiresAt, imageCount } = generation.params ?? {};
  const local = (index: number) => stableMediaPath(generation.id) + '?input=' + index;
  const readable = (url: unknown): url is string => typeof url === 'string' && /^(?:\/api\/media\/|https?:\/\/)/.test(url);
  if (Array.isArray(referenceImages) && referenceImages.length) {
    return mediaExpiresAt ? referenceImages.filter(readable)
      : referenceImages.map((url, index) => readable(url) ? url : local(index));
  }
  if (readable(sourceImageUrl)) return [sourceImageUrl];
  if (mediaExpiresAt) return [];
  // Legacy records can still have reference files in the database or on disk.
  if (sourceGenerationId) return [stableMediaPath(sourceGenerationId)];
  const count = Math.min(10, Number(imageCount) || 0);
  return Array.from({ length: count }, (_, index) => local(index));
}

export function buildReusableImageReferenceFromId(
  generationId: string,
  prompt = '',
  previewUrl = stableMediaPath(generationId)
): ReusableImageReference {
  return {
    generationId,
    sourceUrl: stableMediaPath(generationId),
    previewUrl,
    prompt,
  };
}
