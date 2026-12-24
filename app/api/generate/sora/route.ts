import { readVideo, videoSubmission, videoReferenceDigest, VideoInputError, validateVideoImages } from '@/lib/video-upload';
import { editTier, formatUploadLimit, referenceError, videoReferenceLimits, type VideoLimits } from '@/lib/video-references';
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getVideoModelWithChannel } from '@/lib/db/video-catalog-runtime';
import { admitGeneration, validRequestId } from '@/lib/db/generation-client-request';
import { MAX_REFERENCE_BYTES, validReference } from '@/lib/media-input';
import { runVideo } from '@/lib/video-task';
import { getRateLimitConfig } from '@/lib/db/system-config-rate-limit';
import { checkRateLimit } from '@/lib/rate-limit';
import { assertPromptsAllowed, isPromptBlockedError } from '@/lib/prompt-blocklist';
import { resolveVideoOptions } from '@/lib/sora';
import { addStoredReferences, referenceSources } from '@/lib/reference-video';

export const maxDuration = 900;
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const [session, rateLimits] = await Promise.all([getServerSession(authOptions), getRateLimitConfig()]);
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const rate = checkRateLimit(request, {
      maxRequests: Math.max(1, Number(rateLimits.videoMaxRequests) || 30),
      windowSeconds: Math.max(1, Number(rateLimits.videoWindowSeconds) || 60),
    }, 'generate-sora-video');
    if (!rate.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rate.headers });
    }
    const upload = await videoSubmission(request).catch(error => {
      if (error instanceof VideoInputError) throw error;
      return null;
    });
    if (!upload) return NextResponse.json({ error: 'Invalid video upload or request body' }, { status: 400 });
    const { data: body, videos } = upload;
    if (!body || typeof body.modelId !== 'string' || typeof body.prompt !== 'string' || !body.prompt.trim()) {
      return NextResponse.json({ error: 'Model and prompt are required' }, { status: 400 });
    }
    if ([body.duration, body.aspectRatio, body.resolution].some(value => value != null && typeof value !== 'string')) {
      return NextResponse.json({ error: 'Invalid video options' }, { status: 400 });
    }
    const prompt = body.prompt.trim();
    const [config] = await Promise.all([getVideoModelWithChannel(body.modelId), assertPromptsAllowed([prompt])]);
    if (!config) return NextResponse.json({ error: 'Unknown video model' }, { status: 404 });
    const { model } = config;
    const limits: VideoLimits = videoReferenceLimits(config.channel.type, model.apiModel, body.duration || model.defaultDuration);
    if (body.images !== undefined || body.referenceImages !== undefined) {
      return NextResponse.json({ error: '请使用 files 或 referenceImageUrl 提交参考图' }, { status: 400 });
    }
    const files = body.files ?? [];
    const sources = referenceSources(body, Array.isArray(files) ? files.length : 0, videos.length);
    const { imageCount, videoCount, sourceGenerationId, sourceVideoGenerationId } = sources;
    if (!Array.isArray(files) || imageCount > limits.images || !files.every(validReference) || !validRequestId(body.clientRequestId)) {
      return NextResponse.json({ error: 'Invalid reference image' }, { status: 400 });
    }
    if (videoCount > limits.videos || (videoCount && !model.features.videoToVideo) ||
        (imageCount && !model.features.imageToVideo) ||
        (!imageCount && !videoCount && !model.features.textToVideo) || (limits.edit && imageCount && videoCount)) {
      return NextResponse.json({ error: 'Unsupported video mode' }, { status: 400 });
    }
    const origin = request.nextUrl.origin;
    let bytes = files.reduce((sum: number, file: { data: string }) =>
      sum + Buffer.byteLength(file.data.slice(file.data.indexOf(',') + 1), 'base64'), 0) +
      videos.reduce((sum, video) => sum + video.size, 0);
    if (bytes > limits.maxBytes) {
      return NextResponse.json({ error: '本站素材合计上限为 ' + formatUploadLimit(limits.maxBytes) }, { status: 400 });
    }
    bytes = await addStoredReferences(sources, files, videos, {
      userId: session.user.id, signal: request.signal, maxBytes: limits.maxBytes,
      maxImageBytes: MAX_REFERENCE_BYTES, maxVideoBytes: limits.maxVideoBytes, bytes,
    });
    let clips;
    try {
      validateVideoImages(config.channel.type, files);
      clips = await Promise.all(videos.map(video => readVideo(video, limits)));
    } catch (error) {
      const message = error instanceof VideoInputError ? error.message : '无法读取参考视频，请检查格式和视频轨道';
      return NextResponse.json({ error: message }, { status: 400 });
    }
    const problem = referenceError(limits, files.length, clips.map(clip => clip.seconds), bytes);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    const referenceVideos = clips.map(clip => clip.file);
    const editing = limits.edit && clips.length > 0;
    let options;
    try {
      const tier = editing ? editTier(model.durations, clips[0].seconds) : undefined;
      if (editing && !tier) throw new Error('No configured duration covers this video');
      options = resolveVideoOptions(config, {
        prompt, files, referenceVideos, resolution: body.resolution,
        duration: tier?.value ?? body.duration, aspectRatio: editing ? undefined : body.aspectRatio,
      });
    } catch (error) {
      return NextResponse.json({ error: (error as Error).message }, { status: 400 });
    }
    const params = {
      videoCount: clips.length || undefined, sourceGenerationId, sourceVideoGenerationId,
      referenceDigest: videoReferenceDigest([...files, ...referenceVideos]),
      modelId: model.id, model: model.apiModel, modelName: model.name, imageCount: files.length, clientRequestId: body.clientRequestId,
      aspectRatio: options.inheritRatio ? undefined : options.ratio,
      resolution: options.resolution, duration: options.duration.value, progress: 0,
    };
    const { generation, created } = await admitGeneration({
      userId: session.user.id, type: 'sora-video', prompt, params,
      resultUrl: '', cost: options.duration.cost, status: 'pending', balancePrecharged: true,
    });
    if (created) void runVideo(generation, { ...params, prompt, files, referenceVideos }, config, origin)
      .catch(error => console.error('Video settlement failed', generation.id, error));
    return NextResponse.json({ success: true, data: { id: generation.id, status: generation.status, type: generation.type } });
  } catch (error) {
    if (error instanceof VideoInputError) return NextResponse.json({ error: error.message }, { status: 400 });
    if (error instanceof Error && error.message === 'Daily limit reached') {
      return NextResponse.json({ error: '今日生成次数已达上限' }, { status: 429 });
    }
    const message = error instanceof Error ? error.message : 'Video generation failed';
    if (message.startsWith('Request ID already used')) return NextResponse.json({ error: message }, { status: 409 });
    const status = message === 'Insufficient balance' ? 402 : isPromptBlockedError(error) ? 400 : 500;
    if (status === 500) console.error('Video submission failed', error);
    return NextResponse.json({ error: status === 500 ? 'Video generation failed' : message }, { status });
  }
}
