import { createHash } from 'node:crypto';
import { readVideo, videoSubmission } from '@/lib/video-upload';
import { editTier, referenceError, videoReferenceLimits } from '@/lib/video-references';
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
    const upload = await videoSubmission(request).catch(() => null);
    if (!upload) return NextResponse.json({ error: 'Invalid video upload or request body' }, { status: 400 });
    const { data: body, videos } = upload;
    if (!body || typeof body.modelId !== 'string' || typeof body.prompt !== 'string' || !body.prompt.trim()) {
      return NextResponse.json({ error: 'Model and prompt are required' }, { status: 400 });
    }
    const prompt = body.prompt.trim();
    const [config] = await Promise.all([getVideoModelWithChannel(body.modelId), assertPromptsAllowed([prompt])]);
    if (!config) return NextResponse.json({ error: 'Unknown video model' }, { status: 404 });
    const { model } = config;
    const limits = videoReferenceLimits(config.channel.type, model.apiModel, body.duration || model.defaultDuration);
    const files = body.files ?? [];
    const imageCount = Array.isArray(files) ? files.length + Number(!!body.referenceImageUrl) : 0;
    if (!Array.isArray(files) || imageCount > limits.images || !files.every(validReference) ||
        (body.referenceImageUrl && typeof body.referenceImageUrl !== 'string') || !validRequestId(body.clientRequestId)) {
      return NextResponse.json({ error: 'Invalid reference image' }, { status: 400 });
    }
    if (videos.length > limits.videos || (imageCount && !model.features.imageToVideo) ||
        (!imageCount && !videos.length && !model.features.textToVideo) || (limits.edit && imageCount && videos.length)) {
      return NextResponse.json({ error: 'Unsupported video mode' }, { status: 400 });
    }
    const clips = await Promise.all(videos.map(video => readVideo(video, limits))).catch(() => null);
    if (!clips) return NextResponse.json({ error: limits.fps ? '请使用含有效视频轨道的 24 fps 视频' : '无法读取参考视频，请检查格式' }, { status: 400 });
    const editing = limits.edit && clips.length > 0;
    let options;
    try {
      if (editing) {
        const tier = editTier(model.durations, clips[0].seconds);
        if (!tier) throw new Error('No configured duration covers this video');
        options = resolveVideoOptions(config, { duration: tier.value });
      } else {
        options = resolveVideoOptions(config, body);
      }
    } catch (error) {
      return NextResponse.json({ error: (error as Error).message }, { status: 400 });
    }
    const origin = request.nextUrl.origin;
    if (body.referenceImageUrl) {
      const { fetchReferenceImage } = await import('@/lib/reference-image');
      const reference = await fetchReferenceImage(body.referenceImageUrl, {
        origin, userId: session.user.id, userRole: session.user.role, maxBytes: MAX_REFERENCE_BYTES,
      }).catch(() => null);
      if (!reference) return NextResponse.json({ error: 'Reference image is unavailable' }, { status: 400 });
      const image = { mimeType: reference.mimeType, data: reference.dataUrl };
      if (!validReference(image)) return NextResponse.json({ error: 'Invalid reference image' }, { status: 400 });
      files.push(image);
    }
    const bytes = files.reduce((sum: number, file: { data: string }) =>
      sum + Buffer.byteLength(file.data.slice(file.data.indexOf(',') + 1), 'base64'), 0) +
      videos.reduce((sum, video) => sum + video.size, 0);
    const problem = referenceError(limits, files.length, clips.map(clip => clip.seconds), bytes);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    const referenceVideos = clips.map(clip => clip.file);
    const hash = createHash('sha256');
    for (const file of [...files, ...referenceVideos]) hash.update(file.mimeType).update(file.data);
    const params = {
      videoCount: clips.length || undefined,
      referenceDigest: files.length || clips.length ? hash.digest('hex') : undefined,
      modelId: model.id, model: model.apiModel, modelName: model.name, imageCount: files.length, clientRequestId: body.clientRequestId,
      aspectRatio: editing ? undefined : body.aspectRatio || model.defaultAspectRatio, duration: options.duration.value, progress: 0,
    };
    const { generation, created } = await admitGeneration({
      userId: session.user.id, type: 'sora-video', prompt, params,
      resultUrl: '', cost: options.duration.cost, status: 'pending', balancePrecharged: true,
    });
    if (created) void runVideo(generation, { ...params, prompt, files, referenceVideos }, config, origin)
      .catch(error => console.error('Video settlement failed', generation.id, error));
    return NextResponse.json({ success: true, data: { id: generation.id, status: generation.status, type: generation.type } });
  } catch (error) {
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
