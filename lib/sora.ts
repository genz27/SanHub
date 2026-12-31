import { createHash } from 'node:crypto';
import { frameModes, H3_MODEL, H3_MAX_ASSETS, H3_MAX_AUDIOS, H3_MAX_BODY_BYTES } from './minimax-limits';
import { generateMinimaxVideo } from './minimax-video';
import { generateMeaiccVideo } from './meaicc-video';
import { meaiccBucket, type StoredImages } from './meaicc-media';
import type { SoraGenerateRequest } from '@/types';
import { getVideoModelWithChannel } from './db/video-catalog-runtime';
import { modelBase, supportsProvider } from './media-providers';
import { meaiccFrameModes, videoOutputOptions, videoPromptError, videoRatio, videoReferenceLimits } from './video-references';
import { meaiccProfile } from './meaicc-models';
import { appendImage, googleInteraction, imageBytes, imageUrl, nativeApi, waitForMedia } from './native-api';

type VideoConfig = NonNullable<Awaited<ReturnType<typeof getVideoModelWithChannel>>>;

function minimaxBody(request: Partial<SoraGenerateRequest>, duration: number, ratio: string, resolution: string) {
  const { prompt, files = [], referenceVideos = [], referenceAudios = [], frameMode = 'reference', generateAudio = true } = request;
  const frames = frameMode !== 'reference';
  if (!frameModes.includes(frameMode) || typeof generateAudio !== 'boolean') throw new Error('Invalid H3 video options');
  if (frames && (files.length !== (frameMode === 'first_last' ? 2 : 1) || referenceVideos.length || referenceAudios.length)) {
    throw new Error('请按首尾帧模式提供对应图片，不能与其他参考素材混用');
  }
  if (referenceAudios.length > H3_MAX_AUDIOS || files.length + referenceVideos.length + referenceAudios.length > H3_MAX_ASSETS) {
    throw new Error('H3 参考音频最多 3 段，所有参考素材合计最多 12 个');
  }
  const content = [
    { type: 'text', text: prompt },
    ...files.map((file, i) => ({
      type: 'image_url', role: !frames ? 'reference_image' : i === 1 || frameMode === 'last_frame' ? 'last_frame' : 'first_frame',
      image_url: { url: imageUrl(file) },
    })),
    ...referenceVideos.map(file => ({ type: 'video_url', role: 'reference_video', video_url: { url: imageUrl(file) } })),
    ...referenceAudios.map(file => ({ type: 'audio_url', role: 'reference_audio', audio_url: { url: imageUrl(file) } })),
  ];
  const body = { model: H3_MODEL, content, resolution, duration, ratio, generate_audio: generateAudio };
  // Validated data URIs contain only ASCII without JSON escapes. Count them without creating a second large string.
  let mediaBytes = 0;
  const envelope = JSON.stringify(body, (key, value) => {
    if (key !== 'url') return value;
    mediaBytes += value.length;
    return '';
  });
  if (mediaBytes + Buffer.byteLength(envelope) > H3_MAX_BODY_BYTES) {
    throw new Error('H3 编码后请求体不能超过 64 MiB，请压缩素材');
  }
  return body;
}

export function resolveVideoOptions(config: VideoConfig, request: Partial<SoraGenerateRequest>) {
  const { channel, model, effectiveBaseUrl, effectiveApiKey } = config;
  if (!channel.enabled || !model.enabled || !supportsProvider(channel.type, 'video')) {
    throw new Error('Video model is unavailable');
  }
  if (!effectiveApiKey.split(',').some(key => key.trim()) || !model.apiModel) throw new Error('Missing video credentials');
  const baseUrl = modelBase(channel.type, 'video', effectiveBaseUrl, model.apiModel);
  const duration = model.durations.find(d => d.value === (request.duration ?? model.defaultDuration));
  if (!duration || !/^[1-9]\d*s?$/.test(duration.value) || !Number.isSafeInteger(duration.cost) || duration.cost < 0) {
    throw new Error('Invalid video duration or price');
  }
  const { files = [], referenceVideos = [], referenceAudios = [] } = request;
  const h3 = channel.type === 'minimax';
  const meaicc = channel.type === 'meaicc';
  if ((!h3 && request.generateAudio !== undefined) ||
      (!h3 && !meaicc && (referenceAudios.length || request.frameMode !== undefined))) {
    throw new Error('Unsupported video reference options');
  }
  const { frameMode = h3 || meaicc ? 'reference' : undefined, generateAudio = h3 ? true : undefined } = request;
  if (meaicc) {
    if (!request.prompt?.trim()) throw new Error('Missing video prompt');
    const profile = meaiccProfile(model.apiModel);
    if (!profile || !meaiccFrameModes.some(mode => mode === frameMode) || referenceAudios.length > profile.audios) {
      throw new Error('Invalid Meaicc reference options');
    }
    if (profile.pairOnly && (frameMode === 'first_frame' || (files.length && files.length !== 2))) {
      throw new Error('当前模型仅支持文生视频或两张首尾帧图片');
    }
    if (frameMode !== 'reference' && (files.length !== (frameMode === 'first_last' ? 2 : 1) ||
        referenceVideos.length || referenceAudios.length)) {
      throw new Error('请按模式提供首帧或首尾帧图片，不能混入其他素材');
    }
  }
  const limits = videoReferenceLimits(channel.type, model.apiModel, duration.value);
  if (files.length > limits.images || referenceVideos.length > limits.videos ||
      (referenceVideos.length && limits.edit && files.length)) throw new Error('Unsupported video references');
  if (channel.type === 'vertex' && model.apiModel.startsWith('veo-') &&
      files.some(file => !['image/jpeg', 'image/png'].includes(file.mimeType))) {
    throw new Error('Veo 参考图请使用 JPEG 或 PNG');
  }
  const promptError = videoPromptError(channel.type, model.apiModel, request.prompt || '', files.length, referenceVideos.length);
  if (promptError) throw new Error(promptError);
  const options = videoOutputOptions(channel.type, model.apiModel, duration.value, files.length, referenceVideos.length, frameMode);
  const seconds = parseInt(duration.value, 10);
  if (!Number.isSafeInteger(seconds) || (options.known && !options.seconds.includes(seconds))) {
    throw new Error('Invalid video duration');
  }
  const frames = h3 && frameMode !== 'reference';
  const ratio = frames ? 'adaptive' : videoRatio(request.aspectRatio ?? model.defaultAspectRatio);
  const adaptive = h3 && ratio === 'adaptive';
  if ((!adaptive && !model.aspectRatios.some(a => videoRatio(a.value) === ratio)) ||
      (options.known && !options.ratios.includes(ratio))) {
    throw new Error('Invalid video aspect ratio');
  }
  if (request.resolution != null && !options.resolutions.includes(request.resolution)) {
    throw new Error('Invalid video resolution');
  }
  const resolution = request.resolution ?? (options.defaultResolution || undefined);
  const h3Body = h3 ? minimaxBody(request, seconds, ratio, resolution ?? options.defaultResolution) : undefined;
  const inheritRatio = options.inheritRatio || (meaicc && frameMode !== 'reference' && request.aspectRatio === undefined);
  return { baseUrl, ratio, seconds, duration, resolution, inheritRatio, frameMode, generateAudio, h3Body };
}

export async function prepareVideoOptions(config: VideoConfig, request: Partial<SoraGenerateRequest>) {
  const options = resolveVideoOptions(config, request);
  if (config.channel.type === 'meaicc' && (request.files?.length || request.referenceVideos?.length || request.referenceAudios?.length)) {
    await meaiccBucket();
  }
  return options;
}

export async function generateNativeVideo(
  request: SoraGenerateRequest,
  onProgress?: (progress: number) => void,
  resolved?: VideoConfig,
  ownerId?: string,
  stored?: StoredImages
) {
  const config = resolved ?? (request.modelId ? await getVideoModelWithChannel(request.modelId) : null);
  if (!config) throw new Error('Unknown video model');
  const { baseUrl, ratio, seconds, duration, resolution, inheritRatio, h3Body } = resolveVideoOptions(config, request);
  const { model: { apiModel: model }, channel, effectiveApiKey: apiKey } = config;
  const api = nativeApi({ ...channel, baseUrl, apiKey }, 'video', request.prompt);
  const { prompt, files = [], referenceVideos = [] } = request;
  const image = files[0];
  const result = (url: string) => ({ type: 'sora-video' as const, cost: duration.cost, url });

  if (h3Body) {
    return { ...result(''), content: await generateMinimaxVideo(api, h3Body, onProgress) };
  }

  if (api.type === 'meaicc') {
    const content = await generateMeaiccVideo(api, model, request, {
      duration: seconds, resolution: resolution!, ratio: inheritRatio ? undefined : ratio,
    }, onProgress, stored);
    return { ...result(''), content };
  }

  if (api.type === 'vertex' && model.startsWith('veo-')) {
    const endpoint = baseUrl + '/publishers/google/models/' + encodeURIComponent(model);
    const operation = await api.json(endpoint + ':predictLongRunning', {
      instances: [{
        prompt,
        image: files.length === 1 ? { bytesBase64Encoded: imageBytes(image), mimeType: image.mimeType } : undefined,
        referenceImages: files.length > 1 ? files.map(file => ({
          image: { bytesBase64Encoded: imageBytes(file), mimeType: file.mimeType }, referenceType: 'asset',
        })) : undefined,
      }],
      parameters: { aspectRatio: ratio, durationSeconds: seconds, resolution, sampleCount: 1 },
    });
    if (!operation.name) throw new Error('Missing Google operation name');
    return result(await waitForMedia(async () => {
      const job = await api.json(endpoint + ':fetchPredictOperation', { operationName: operation.name }, true);
      if (job.error) throw new Error('Veo generation failed');
      if (!job.done) return;
      const video = job.response?.videos?.[0];
      if (!video?.bytesBase64Encoded) throw new Error('Missing Veo video');
      return 'data:video/mp4;base64,' + video.bytesBase64Encoded;
    }));
  }

  if (api.type === 'gemini' || api.type === 'vertex') {
    return result(await googleInteraction(api, model, prompt, files, {
      type: 'video', aspect_ratio: ratio, duration: seconds + 's', resolution,
    }, referenceVideos));
  }

  const endpoint = baseUrl + '/videos';
  if (api.type === 'xai') {
    const job = referenceVideos.length
      ? await api.json(endpoint + '/edits', { model, prompt, video: { url: imageUrl(referenceVideos[0]) } })
      : await api.json(endpoint + '/generations', {
          model, prompt, duration: seconds, aspect_ratio: inheritRatio ? undefined : ratio, resolution,
          image: files.length === 1 ? { url: imageUrl(image) } : undefined,
          reference_images: files.length > 1 ? files.map(file => ({ url: imageUrl(file) })) : undefined,
        });
    if (!job.request_id) throw new Error('Missing xAI request ID');
    return result(await waitForMedia(async () => {
      const task = await api.json(endpoint + '/' + encodeURIComponent(job.request_id));
      if (task.status === 'pending') return;
      if (task.status !== 'done' || !/^https?:\/\//.test(task.video?.url)) throw new Error('xAI video failed');
      return task.video.url as string;
    }));
  }

  let body: object;
  if (api.type === 'meta') {
    body = {
      model, prompt, duration: seconds, ratio,
      safety_identifier: ownerId ? createHash('sha256').update(ownerId).digest('hex') : undefined,
      reference_videos: referenceVideos.length ? referenceVideos.map(file => ({ video_url: imageUrl(file) })) : undefined,
      reference_images: image ? files.map(file => ({ image_url: imageUrl(file) })) : undefined,
    };
  } else if (api.type === 'openai-video') {
    const form = new FormData();
    form.append('model', model);
    form.append('prompt', prompt);
    form.append('seconds', String(seconds));
    form.append('size', ratio === '9:16' ? '720x1280' : '1280x720');
    if (image) appendImage(form, 'input_reference', image);
    body = form;
  } else {
    throw new Error('Unsupported video provider');
  }
  const job = await api.json(endpoint, body);
  if (!job.id) throw new Error('Missing video job ID');
  const url = endpoint + '/' + encodeURIComponent(job.id);
  let task = job;
  await waitForMedia(async () => {
    if (!task) task = await api.json(url);
    if (task.status === 'completed') return 'completed';
    if (!['queued', 'in_progress'].includes(task.status)) throw new Error('Video generation failed');
    if (Number.isFinite(task.progress)) onProgress?.(Math.min(99, task.progress));
    task = undefined;
  }, api.type === 'meta' ? 10_000 : undefined);
  return { type: 'sora-video' as const, cost: duration.cost, url: '', content: await api.send(url + '/content') };
}
