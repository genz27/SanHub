import type { NextRequest } from 'next/server';
import { getVideoModelWithChannel } from '@/lib/db/video-catalog-runtime';
import { admitGeneration, validRequestId } from '@/lib/db/generation-client-request';
import { assertPromptsAllowed } from '@/lib/prompt-blocklist';
import { resolveVideoOptions } from '@/lib/sora';
import { boundedVideoBody, videoReferenceDigest } from '@/lib/video-upload';
import { serviceVideoReferences } from '@/lib/v1-video-references';
import { MUSE_VIDEO_SIZES, videoRatio } from '@/lib/video-references';
import { runVideo } from '@/lib/video-task';
import { buildErrorResponse } from '@/lib/v1';
import { requireApiKey, SERVICE_OWNER, serviceModels, videoStatus } from '@/lib/v1-media';

export const dynamic = 'force-dynamic';
export const maxDuration = 900;

export async function POST(request: NextRequest) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const clientRequestId = request.headers.get('Idempotency-Key') ?? undefined;
  if (!validRequestId(clientRequestId)) return buildErrorResponse('Invalid Idempotency-Key', 400);
  let body;
  try {
    const input = boundedVideoBody(request);
    if (request.headers.get('content-type')?.includes('multipart/form-data')) {
      const form = await input.formData();
      body = Object.fromEntries(form);
      let fields = 0;
      form.forEach(() => { fields++; });
      if (fields !== Object.keys(body).length) return buildErrorResponse('Duplicate video parameter', 400);
      for (const key of ['reference_images', 'reference_videos']) {
        if (typeof body[key] === 'string') body[key] = JSON.parse(body[key]);
      }
    } else {
      body = await input.json();
    }
  } catch {
    return buildErrorResponse('Invalid request body', 400);
  }
  if (typeof body?.prompt !== 'string' || !body.prompt.trim() || typeof body.model !== 'string') {
    return buildErrorResponse('Model and prompt are required', 400);
  }
  const prompt = body.prompt.trim();
  const selected = (await serviceModels()).find(item => item.kind === 'video' &&
    (item.publicId === body.model || item.id === body.model));
  const config = selected && await getVideoModelWithChannel(selected.id);
  if (!config) return buildErrorResponse('Unknown video model', 400);
  const { model } = config;
  const allowed = ['model', 'prompt', 'seconds', 'size', 'input_reference'];
  if (config.channel.type === 'meta') allowed.push('reference_images', 'reference_videos', 'duration', 'ratio', 'resolution');
  if (Object.keys(body).some(key => !allowed.includes(key))) return buildErrorResponse('Unsupported video parameter', 400);
  if (('duration' in body && 'seconds' in body) || ('ratio' in body && 'size' in body)) {
    return buildErrorResponse('Conflicting video parameters', 400);
  }
  if ('resolution' in body && body.resolution !== '720p') return buildErrorResponse('Invalid resolution', 400);
  const size = body.size;
  const sizes = config.channel.type === 'meta' ? MUSE_VIDEO_SIZES : { '16:9': '1280x720', '9:16': '720x1280' };
  const ratio = 'ratio' in body ? body.ratio : Object.entries(sizes).find(([, pixels]) => pixels === size)?.[0];
  if (('size' in body || 'ratio' in body) && !Object.keys(sizes).includes(ratio)) {
    return buildErrorResponse('Invalid size or ratio', 400);
  }
  const aspectRatio = ratio ? model.aspectRatios.find(a => videoRatio(a.value) === ratio)?.value
    : model.defaultAspectRatio;
  if (!aspectRatio) return buildErrorResponse('Unsupported aspect ratio', 400);
  const seconds = 'duration' in body ? body.duration : body.seconds;
  if (seconds !== undefined && (!['string', 'number'].includes(typeof seconds) || !/^[1-9]\d*$/.test(String(seconds)))) {
    return buildErrorResponse('Invalid seconds', 400);
  }
  const duration = seconds === undefined ? model.defaultDuration
    : model.durations.find(item => parseInt(item.value, 10) === Number(seconds))?.value;
  if (!duration) return buildErrorResponse('Unsupported seconds', 400);
  let references;
  let options;
  try {
    await assertPromptsAllowed([prompt]);
    references = await serviceVideoReferences(body, config.channel.type, model.apiModel, duration);
    const { files, referenceVideos } = references;
    if ((files.length && !model.features.imageToVideo) || (referenceVideos.length && !model.features.videoToVideo) ||
        (!files.length && !referenceVideos.length && !model.features.textToVideo)) {
      return buildErrorResponse('Unsupported video mode', 400);
    }
    options = resolveVideoOptions(config, {
      prompt, files, referenceVideos, duration, aspectRatio,
      resolution: size && config.channel.type === 'xai' ? '720p' : body.resolution,
    });
  } catch (error) {
    return buildErrorResponse((error as Error).message, 400);
  }
  const { files, referenceVideos } = references;
  const params = {
    modelId: model.id, model: model.apiModel, modelName: model.name, imageCount: files.length,
    videoCount: referenceVideos.length || undefined, referenceDigest: videoReferenceDigest([...files, ...referenceVideos]),
    aspectRatio: options.inheritRatio ? undefined : aspectRatio,
    resolution: options.resolution, duration, clientRequestId,
  };
  try {
    const { generation, created } = await admitGeneration({
      userId: SERVICE_OWNER, type: 'sora-video', prompt, params, resultUrl: '', cost: 0, status: 'pending',
    }, false);
    if (created) {
      void runVideo(generation, { ...params, prompt, files, referenceVideos }, config, request.nextUrl.origin)
        .catch(error => console.error('Video settlement failed', generation.id, error));
    }
    return Response.json(videoStatus(generation), { status: created ? 201 : 200 });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Request ID already used')) return buildErrorResponse(error.message, 409);
    return buildErrorResponse('Video submission failed', 500, 'server_error');
  }
}
