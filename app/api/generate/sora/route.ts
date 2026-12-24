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
    const [session, limits] = await Promise.all([getServerSession(authOptions), getRateLimitConfig()]);
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const rate = checkRateLimit(request, {
      maxRequests: Math.max(1, Number(limits.videoMaxRequests) || 30),
      windowSeconds: Math.max(1, Number(limits.videoWindowSeconds) || 60),
    }, 'generate-sora-video');
    if (!rate.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rate.headers });
    }
    const body = await request.json().catch(() => null);
    if (!body || typeof body.modelId !== 'string' || typeof body.prompt !== 'string' || !body.prompt.trim()) {
      return NextResponse.json({ error: 'Model and prompt are required' }, { status: 400 });
    }
    const prompt = body.prompt.trim();
    const [config] = await Promise.all([getVideoModelWithChannel(body.modelId), assertPromptsAllowed([prompt])]);
    if (!config) return NextResponse.json({ error: 'Unknown video model' }, { status: 404 });
    const { model } = config;
    let options;
    try {
      options = resolveVideoOptions(config, body);
    } catch (error) {
      return NextResponse.json({ error: (error as Error).message }, { status: 400 });
    }
    const files = body.files ?? [];
    if (!Array.isArray(files) || files.length + Number(!!body.referenceImageUrl) > 1 ||
        !files.every(validReference) || (body.referenceImageUrl && typeof body.referenceImageUrl !== 'string') ||
        !validRequestId(body.clientRequestId)) {
      return NextResponse.json({ error: 'Invalid reference image' }, { status: 400 });
    }
    const withImage = !!(files.length || body.referenceImageUrl);
    if (!(withImage ? model.features.imageToVideo : model.features.textToVideo)) {
      return NextResponse.json({ error: 'Unsupported video mode' }, { status: 400 });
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
    const params = {
      modelId: model.id, model: model.apiModel, modelName: model.name, imageCount: files.length, clientRequestId: body.clientRequestId,
      aspectRatio: body.aspectRatio || model.defaultAspectRatio, duration: options.duration.value, progress: 0,
    };
    const { generation, created } = await admitGeneration({
      userId: session.user.id, type: 'sora-video', prompt, params,
      resultUrl: '', cost: options.duration.cost, status: 'pending', balancePrecharged: true,
    });
    if (created) void runVideo(generation, { ...params, prompt, files }, config, origin)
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
