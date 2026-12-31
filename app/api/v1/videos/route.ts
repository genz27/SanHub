import type { NextRequest } from 'next/server';
import { getVideoModelWithChannel } from '@/lib/db/video-catalog-runtime';
import { admitGeneration, validRequestId } from '@/lib/db/generation-client-request';
import { assertPromptsAllowed } from '@/lib/prompt-blocklist';
import { prepareVideoOptions } from '@/lib/sora';
import { boundedVideoBody, videoReferenceDigest } from '@/lib/video-upload';
import { serviceVideoReferences } from '@/lib/v1-video-references';
import { H3_MODEL, h3Ratios, minimaxOutput } from '@/lib/minimax-limits';
import { meaiccOutput, meaiccProfile } from '@/lib/meaicc-models';
import { MUSE_VIDEO_SIZES, videoRatio } from '@/lib/video-references';
import { runVideo } from '@/lib/video-task';
import { buildErrorResponse } from '@/lib/v1';
import { requireApiKey, SERVICE_OWNER, serviceModels, videoStatus } from '@/lib/v1-media';

export const dynamic = 'force-dynamic';
export const maxDuration = 4200;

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
      for (const key of ['reference_images', 'reference_videos', 'reference_audios']) {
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
  const models = (await serviceModels()).filter(item => item.kind === 'video');
  const selected = models.find(item => item.publicId === body.model || item.id === body.model)
    ?? (body.model === H3_MODEL.toLowerCase()
      ? models.find(item => item.publicId === H3_MODEL && item.channelType === 'minimax') : undefined);
  const config = selected && await getVideoModelWithChannel(selected.id);
  if (!config) return buildErrorResponse('Unknown video model', 400);
  const { model } = config;
  const h3 = config.channel.type === 'minimax';
  const meaicc = config.channel.type === 'meaicc';
  const allowed = ['model', 'prompt', 'seconds', 'size', 'input_reference'];
  if (h3) allowed.push('generate_audio');
  if (h3 || meaicc) allowed.push('reference_audios', 'frame_mode');
  if (h3 || meaicc || config.channel.type === 'meta') allowed.push('reference_images', 'reference_videos', 'duration', 'ratio', 'resolution');
  if (Object.keys(body).some(key => !allowed.includes(key))) return buildErrorResponse('Unsupported video parameter', 400);
  if (('duration' in body && 'seconds' in body) || ('ratio' in body && 'size' in body)) {
    return buildErrorResponse('Conflicting video parameters', 400);
  }
  if ('resolution' in body && (typeof body.resolution !== 'string' || (!h3 && !meaicc && body.resolution !== '720p'))) {
    return buildErrorResponse('Invalid resolution', 400);
  }
  const size = body.size;
  const sizes = config.channel.type === 'meta' ? MUSE_VIDEO_SIZES : { '16:9': '1280x720', '9:16': '720x1280' };
  const output = size === undefined ? undefined : h3 ? minimaxOutput(size) : meaicc ? meaiccOutput(model.apiModel, size) : undefined;
  if ((h3 || meaicc) && size !== undefined && (!output || ('resolution' in body && body.resolution !== output.resolution))) {
    return buildErrorResponse('Invalid size or conflicting resolution', 400);
  }
  const ratio = 'ratio' in body ? body.ratio : output?.ratio ?? Object.entries(sizes).find(([, pixels]) => pixels === size)?.[0];
  const ratios = h3 ? [...h3Ratios, 'adaptive'] : meaicc ? meaiccProfile(model.apiModel)?.ratios ?? [] : Object.keys(sizes);
  if (('size' in body || 'ratio' in body) && !ratios.includes(ratio)) {
    return buildErrorResponse('Invalid size or ratio', 400);
  }
  if ((h3 || meaicc) && 'input_reference' in body && 'frame_mode' in body && body.frame_mode !== 'first_frame') {
    return buildErrorResponse('input_reference requires first_frame mode', 400);
  }
  const frameMode = (h3 || meaicc) && 'input_reference' in body ? 'first_frame' : body.frame_mode;
  const generateAudio = body.generate_audio === 'true' ? true : body.generate_audio === 'false' ? false : body.generate_audio;
  const aspectRatio = h3 && ratio === 'adaptive' ? ratio : ratio
    ? model.aspectRatios.find(a => videoRatio(a.value) === ratio)?.value : model.defaultAspectRatio;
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
    references = await serviceVideoReferences(body, config.channel.type, model.apiModel, duration, request.signal);
    const { files, referenceVideos, referenceAudios } = references;
    if ((files.length && !model.features.imageToVideo) || (referenceVideos.length && !model.features.videoToVideo) ||
        (!files.length && !referenceVideos.length && !model.features.textToVideo)) {
      return buildErrorResponse('Unsupported video mode', 400);
    }
    options = await prepareVideoOptions(config, {
      prompt, files, referenceVideos, referenceAudios, duration, frameMode, generateAudio,
      aspectRatio: meaicc && !ratio ? undefined : aspectRatio,
      resolution: size && config.channel.type === 'xai' ? '720p' : output?.resolution ?? body.resolution,
    });
  } catch (error) {
    return buildErrorResponse((error as Error).message, 400);
  }
  if (request.signal.aborted) return buildErrorResponse('Submission cancelled', 408);
  const { files, referenceVideos, referenceAudios } = references;
  const params = {
    modelId: model.id, model: model.apiModel, modelName: model.name, imageCount: files.length,
    videoCount: referenceVideos.length || undefined, audioCount: referenceAudios.length || undefined,
    frameMode: options.frameMode, generateAudio: options.generateAudio,
    referenceDigest: videoReferenceDigest([...files, ...referenceVideos, ...referenceAudios]),
    aspectRatio: options.inheritRatio ? undefined : options.ratio,
    resolution: options.resolution, duration, clientRequestId,
  };
  try {
    const { generation, created } = await admitGeneration({
      userId: SERVICE_OWNER, type: 'sora-video', prompt, params, resultUrl: '', cost: 0, status: 'pending',
    }, false);
    if (created) {
      void runVideo(generation, { ...params, prompt, files, referenceVideos, referenceAudios }, config, request.nextUrl.origin)
        .catch(error => console.error('Video settlement failed', generation.id, error));
    }
    return Response.json(videoStatus(generation), { status: created ? 201 : 200 });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Request ID already used')) return buildErrorResponse(error.message, 409);
    return buildErrorResponse('Video submission failed', 500, 'server_error');
  }
}
