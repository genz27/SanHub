import type { Generation, SoraGenerateRequest } from '@/types';
import type { getVideoModelWithChannel } from './db/video-catalog-runtime';
import { failOrCancelGeneration, updateGeneration, updateGenerationProgress } from './db/generation-mutations';
import { persistGenerationReferenceImages } from './generation-reference-media';
import { generationFailure } from './provider-error';
import { generateNativeVideo } from './sora';

export async function runVideo(
  generation: Generation,
  request: SoraGenerateRequest,
  config: NonNullable<Awaited<ReturnType<typeof getVideoModelWithChannel>>>,
  publicBaseUrl: string
) {
  const { id, userId, cost, params } = generation;
  try {
    const references = request.files?.length
      ? await persistGenerationReferenceImages(id, request.files, publicBaseUrl) : undefined;
    const metadata = { ...params, referenceImages: references };
    if (!await updateGeneration(id, { status: 'processing', params: metadata }, userId)) return;
    let lastProgress = 0;
    const result = await generateNativeVideo(request, progress => {
      if (progress - lastProgress < 5) return;
      lastProgress = progress;
      void updateGenerationProgress(id, progress).catch(error => console.warn('Progress write failed', error));
    }, config, userId);
    const { saveMediaAsync, saveVideoResponse } = await import('@/lib/media-storage');
    const resultUrl = 'content' in result
      ? await saveVideoResponse(id, result.content, publicBaseUrl)
      : await saveMediaAsync(id, result.url, { publicBaseUrl });
    await updateGeneration(id, { status: 'completed', resultUrl, params: { ...metadata, progress: 100 } }, userId);
  } catch (error) {
    const errorMessage = generationFailure(id, 'video', error);
    if (generation.balancePrecharged) {
      await failOrCancelGeneration(id, userId, cost, 'failed', errorMessage);
    } else {
      await updateGeneration(id, { status: 'failed', errorMessage }, userId);
    }
  }
}
