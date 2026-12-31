import { readReferenceAudios } from '@/lib/minimax-input';
import { prepareVideoReferences } from '@/lib/video-prepare';
import { canTrimVideo } from '@/lib/video-trim';
import { parseVideoTrims, videoSubmission, videoReferenceDigest, VideoInputError, validateVideoImages } from '@/lib/video-upload';
import { editTier, formatUploadLimit, referenceError, videoReferenceLimits, type VideoLimits } from '@/lib/video-references';
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getVideoModelWithChannel } from '@/lib/db/video-catalog-runtime';
import { admitGeneration, validRequestId } from '@/lib/db/generation-client-request';
import { MAX_REFERENCE_BYTES, MAX_STORED_REFERENCE_IMAGES, validReference } from '@/lib/media-input';
import { runVideo } from '@/lib/video-task';
import { getRateLimitConfig } from '@/lib/db/system-config-rate-limit';
import { checkRateLimit } from '@/lib/rate-limit';
import { assertPromptsAllowed, isPromptBlockedError } from '@/lib/prompt-blocklist';
import { prepareVideoOptions } from '@/lib/sora';
import { addStoredReferences, referenceSources } from '@/lib/reference-video';

export const maxDuration = 4200;
export const dynamic = 'force-dynamic';

// Browser uploads have their own contract. Never silently discard a provider
// alias and start a text-only generation when references were intended.
const meaiccFields = new Set([
  'modelId', 'prompt', 'files', 'duration', 'aspectRatio', 'resolution', 'frameMode', 'clientRequestId',
  'expectedImageCount', 'expectedAudioCount', 'expectedVideoCount', 'referenceImageUrl', 'referenceVideoId',
]);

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
    // The multipart parser runs before model lookup. Enforce the selected profile below.
    const upload = await videoSubmission(request, { images: MAX_STORED_REFERENCE_IMAGES, videos: 10, audios: 10 }).catch(error => {
      if (error instanceof VideoInputError) throw error;
      return null;
    });
    if (!upload) return NextResponse.json({ error: 'Invalid video upload or request body' }, { status: 400 });
    const { data: body, videos, audios } = upload;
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
    if (config.channel.type === 'meaicc' && Object.keys(body).some(key => !meaiccFields.has(key))) {
      return NextResponse.json({ error: '请使用创作页选择素材和首尾帧模式' }, { status: 400 });
    }
    const limits: VideoLimits = videoReferenceLimits(config.channel.type, model.apiModel, body.duration || model.defaultDuration);
    if (body.images !== undefined || body.referenceImages !== undefined) {
      return NextResponse.json({ error: '请使用 files 或 referenceImageUrl 提交参考图' }, { status: 400 });
    }
    if ((!limits.minimax && config.channel.type !== 'meaicc' && (audios.length || body.expectedAudioCount !== undefined)) ||
        'frame_mode' in body || 'generate_audio' in body || 'content' in body) {
      return NextResponse.json({ error: 'Unsupported video parameter' }, { status: 400 });
    }
    const generateAudio = body.generateAudio === 'false' ? false : body.generateAudio === 'true' ? true : body.generateAudio;
    const files = body.files ?? [];
    const sources = referenceSources(body, Array.isArray(files) ? files.length : 0, videos.length, audios.length);
    const { imageCount, videoCount, sourceGenerationId, sourceVideoGenerationId } = sources;
    if (!Array.isArray(files) || imageCount > limits.images || !files.every(validReference) || !validRequestId(body.clientRequestId)) {
      return NextResponse.json({ error: 'Invalid reference image' }, { status: 400 });
    }
    if (videoCount > limits.videos || (videoCount && !model.features.videoToVideo) ||
        (imageCount && !model.features.imageToVideo) ||
        (!imageCount && !videoCount && !model.features.textToVideo) || (limits.edit && imageCount && videoCount)) {
      return NextResponse.json({ error: 'Unsupported video mode' }, { status: 400 });
    }
    const trims = parseVideoTrims(body.referenceVideoTrims, videoCount, limits);
    const origin = request.nextUrl.origin;
    let bytes = files.reduce((sum: number, file: { data: string }) =>
      sum + Buffer.byteLength(file.data.slice(file.data.indexOf(',') + 1), 'base64'), 0) +
      [...videos, ...audios].reduce((sum, file) => sum + file.size, 0);
    if (bytes > limits.maxBytes) {
      return NextResponse.json({ error: '本站素材合计上限为 ' + formatUploadLimit(limits.maxBytes) }, { status: 400 });
    }
    bytes = await addStoredReferences(sources, files, videos, {
      userId: session.user.id, signal: request.signal, maxBytes: limits.maxBytes,
      maxImageBytes: MAX_REFERENCE_BYTES, maxVideoBytes: canTrimVideo(limits) ? undefined : limits.maxVideoBytes, bytes,
    });
    let prepared;
    let referenceAudios;
    try {
      validateVideoImages(config.channel.type, files);
      prepared = await prepareVideoReferences(videos, limits, bytes, trims, request.signal);
      referenceAudios = await readReferenceAudios(audios, config.channel.type, model.apiModel,
        prepared.clips.reduce((sum, clip) => sum + clip.seconds, 0));
    } catch (error) {
      const message = error instanceof VideoInputError ? error.message : '无法读取参考视频，请检查格式和视频轨道';
      return NextResponse.json({ error: message }, { status: 400 });
    }
    const { clips } = prepared;
    const problem = referenceError(limits, files.length, clips.map(clip => clip.seconds), prepared.bytes);
    if (problem) {
      const error = canTrimVideo(limits) ? '参考视频总时长不能超过 ' + limits.maxTotalSeconds + ' 秒，请调整选段' : problem;
      return NextResponse.json({ error }, { status: 400 });
    }
    const referenceVideos = clips.map(clip => clip.file);
    const editing = limits.edit && clips.length > 0;
    let options;
    try {
      const tier = editing ? editTier(model.durations, clips[0].seconds) : undefined;
      if (editing && !tier) throw new Error('No configured duration covers this video');
      options = await prepareVideoOptions(config, {
        prompt, files, referenceVideos, referenceAudios, resolution: body.resolution,
        frameMode: body.frameMode, generateAudio,
        duration: tier?.value ?? body.duration, aspectRatio: editing ? undefined : body.aspectRatio,
      });
    } catch (error) {
      return NextResponse.json({ error: (error as Error).message }, { status: 400 });
    }
    const params = {
      videoCount: clips.length || undefined, sourceGenerationId, sourceVideoGenerationId,
      audioCount: referenceAudios.length || undefined, frameMode: options.frameMode, generateAudio: options.generateAudio,
      referenceDigest: videoReferenceDigest([...files, ...referenceVideos, ...referenceAudios]),
      modelId: model.id, model: model.apiModel, modelName: model.name, imageCount: files.length, clientRequestId: body.clientRequestId,
      aspectRatio: options.inheritRatio ? undefined : options.ratio,
      resolution: options.resolution, duration: options.duration.value, progress: 0,
    };
    if (request.signal.aborted) return NextResponse.json({ error: '已取消提交' }, { status: 408 });
    const { generation, created } = await admitGeneration({
      userId: session.user.id, type: 'sora-video', prompt, params,
      resultUrl: '', cost: options.duration.cost, status: 'pending', balancePrecharged: true,
    });
    if (created) void runVideo(generation, { ...params, prompt, files, referenceVideos, referenceAudios }, config, origin)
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
