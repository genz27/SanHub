import { generationFailure } from '@/lib/provider-error';
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { checkImageConfig, generateImage, type ImageGenerateRequest } from '@/lib/image-generator';
import { getImageModelWithChannel } from '@/lib/db/image-catalog-runtime';
import { admitGeneration, validRequestId } from '@/lib/db/generation-client-request';
import { failOrCancelGeneration, updateGeneration } from '@/lib/db/generation-mutations';
import { getRateLimitConfig } from '@/lib/db/system-config-rate-limit';
import { checkRateLimit } from '@/lib/rate-limit';
import { assertPromptsAllowed, isPromptBlockedError } from '@/lib/prompt-blocklist';
import { imageInputBytes, imageRequestOptions } from '@/lib/image-request';
import { imageReferenceMaxBytes, imageVideoLimits } from '@/lib/image-capabilities';
import { readVideo, videoReferenceDigest, videoSubmission, VideoInputError } from '@/lib/video-upload';
import { referenceError } from '@/lib/video-references';
import { persistGenerationReferenceImages } from '@/lib/generation-reference-media';
import { validReference, MAX_REFERENCE_BYTES, type ReferenceImage } from '@/lib/media-input';
import type { Generation } from '@/types';

export const maxDuration = 600;
export const dynamic = 'force-dynamic';

function invalid(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

async function runImage(
  generation: Generation, request: ImageGenerateRequest,
  config: NonNullable<Awaited<ReturnType<typeof getImageModelWithChannel>>>, publicBaseUrl: string
) {
  const { id, userId, params } = generation;
  try {
    const references = request.images?.length
      ? await persistGenerationReferenceImages(id, request.images, publicBaseUrl) : undefined;
    const metadata = { ...params, referenceImages: references };
    if (!await updateGeneration(id, { status: 'processing', params: { ...metadata, progress: 10 } }, userId)) return;
    const result = await generateImage(request, config);
    const { saveMediaAsync } = await import('@/lib/media-storage');
    const resultUrl = await saveMediaAsync(id, result.url, { publicBaseUrl });
    await updateGeneration(id, { status: 'completed', resultUrl, params: { ...metadata, progress: 100 } }, userId);
  } catch (error) {
    await failOrCancelGeneration(id, userId, generation.cost, 'failed',
      generationFailure(id, 'image', error));
  }
}

export async function POST(request: NextRequest) {
  try {
    const [limits, session] = await Promise.all([getRateLimitConfig(), getServerSession(authOptions)]);
    if (!session?.user?.id) return invalid('Unauthorized', 401);
    const rate = checkRateLimit(request, {
      maxRequests: Math.max(1, Number(limits.imageMaxRequests) || 30),
      windowSeconds: Math.max(1, Number(limits.imageWindowSeconds) || 60),
    }, 'generate-image');
    if (!rate.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rate.headers });
    }
    const submission = await videoSubmission(request, 10).catch(() => null);
    if (!submission) return invalid('Invalid image request or upload too large');
    const { data: body, videos } = submission;
    if (!body || typeof body.modelId !== 'string' || typeof body.prompt !== 'string') {
      return invalid('Model and prompt are required');
    }
    const prompt = body.prompt.trim();
    const clientRequestId = body.clientRequestId ?? body.client_request_id;
    if (!validRequestId(clientRequestId)) return invalid('Invalid client request ID');
    const [config] = await Promise.all([getImageModelWithChannel(body.modelId), assertPromptsAllowed([prompt])]);
    if (!config) return invalid('Unknown image model', 404);
    try {
      checkImageConfig(config);
    } catch (error) {
      return invalid((error as Error).message);
    }
    const { model, channel } = config;
    if (!prompt && !model.allowEmptyPrompt) return invalid('Prompt is required');
    const inputs = body.files ?? body.images ?? [];
    const references = body.referenceImages ?? [];
    if (!Array.isArray(inputs) || !Array.isArray(references)) return invalid('Invalid image list');
    const count = inputs.length + references.length + Number(!!body.referenceImageUrl);
    const clipLimits = imageVideoLimits(channel.type, model.apiModel);
    if (videos.length && (!clipLimits || videos.length > clipLimits.videos)) return invalid('Unsupported video input');
    let options;
    try {
      options = imageRequestOptions(channel.type, model, body, count, prompt);
    } catch (error) {
      return invalid((error as Error).message);
    }
    const urls: string[] = body.referenceImageUrl ? [body.referenceImageUrl, ...references] : references;
    if (!inputs.every(validReference) || urls.some(url => typeof url !== 'string' || !url ||
        url.length > MAX_REFERENCE_BYTES * 4 / 3 + 100)) return invalid('Invalid reference image');
    const images: ReferenceImage[] = [...inputs];
    const origin = request.nextUrl.origin;
    const userId = session.user.id;
    const videoBytes = videos.reduce((sum, video) => sum + video.size, 0);
    let bytes;
    try {
      bytes = imageInputBytes(channel.type, model.apiModel, images, videoBytes);
    } catch (error) {
      return invalid((error as Error).message);
    }
    if (urls.length) {
      const { fetchReferenceImage } = await import('@/lib/reference-image');
      try {
        const maxBytes = imageReferenceMaxBytes(channel.type, model.apiModel);
        for (let offset = 0; offset < urls.length; offset += 3) {
          const loaded = await Promise.all(urls.slice(offset, offset + 3).map(url => fetchReferenceImage(url, {
            origin, userId, userRole: session.user.role, maxBytes,
          })));
          const batch = loaded.map(image => ({ mimeType: image.mimeType, data: image.dataUrl }));
          if (!batch.every(validReference)) return invalid('Invalid reference image');
          bytes = imageInputBytes(channel.type, model.apiModel, batch, bytes);
          images.push(...batch);
        }
      } catch {
        return invalid('Reference image is unavailable');
      }
    }

    const referenceVideos: ReferenceImage[] = [];
    if (videos.length && clipLimits) {
      try {
        const clips = await Promise.all(videos.map(file => readVideo(file, clipLimits)));
        const problem = referenceError(clipLimits, images.length, clips.map(clip => clip.seconds), bytes);
        if (problem) return invalid(problem);
        referenceVideos.push(...clips.map(clip => clip.file));
      } catch (error) {
        return invalid(error instanceof VideoInputError ? error.message : 'Invalid reference video');
      }
    }
    const params = {
      modelId: model.id, model: model.apiModel, modelName: model.name, ...options,
      imageCount: images.length, videoCount: referenceVideos.length || undefined, clientRequestId, progress: 0,
      referenceDigest: videoReferenceDigest([...images, ...referenceVideos]),
    };
    const { generation, created } = await admitGeneration({
      userId, prompt, params, cost: model.costPerGeneration, status: 'pending', balancePrecharged: true,
      type: channel.type === 'modelscope' ? 'zimage-image' : channel.type === 'gitee' ? 'gitee-image' : 'gemini-image',
      resultUrl: '',
    });
    if (created) {
      const safetyIdentifier = createHash('sha256').update(userId).digest('hex');
      void runImage(generation, { ...params, prompt, images, videos: referenceVideos, safetyIdentifier }, config, origin)
        .catch(error => console.error('Image settlement failed', generation.id, error));
    }
    const { id, status, type } = generation;
    return NextResponse.json({ success: true, data: { id, status, type } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Image generation failed';
    if (message === 'Daily limit reached') return invalid('今日生成次数已达上限', 429);
    if (message === 'Insufficient balance') return invalid('余额不足', 402);
    if (message.startsWith('Request ID already used')) return invalid(message, 409);
    if (isPromptBlockedError(error)) return invalid(message);
    console.error('Image submission failed', error);
    return invalid('Image generation failed', 500);
  }
}
