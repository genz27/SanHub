import { createHash } from 'node:crypto';
import type { SoraGenerateRequest } from '@/types';
import { getVideoModelWithChannel } from './db/video-catalog-runtime';
import { modelBase, supportsProvider } from './media-providers';
import { videoOutputOptions, videoPromptError, videoRatio, videoReferenceLimits } from './video-references';
import { appendImage, googleInteraction, imageBytes, imageUrl, nativeApi, waitForMedia } from './native-api';

type VideoConfig = NonNullable<Awaited<ReturnType<typeof getVideoModelWithChannel>>>;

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
  const { files = [], referenceVideos = [] } = request;
  const limits = videoReferenceLimits(channel.type, model.apiModel, duration.value);
  if (files.length > limits.images || referenceVideos.length > limits.videos ||
      (referenceVideos.length && limits.edit && files.length)) throw new Error('Unsupported video references');
  if (channel.type === 'vertex' && model.apiModel.startsWith('veo-') &&
      files.some(file => !['image/jpeg', 'image/png'].includes(file.mimeType))) {
    throw new Error('Veo 参考图请使用 JPEG 或 PNG');
  }
  const promptError = videoPromptError(channel.type, model.apiModel, request.prompt || '', files.length, referenceVideos.length);
  if (promptError) throw new Error(promptError);
  const options = videoOutputOptions(channel.type, model.apiModel, duration.value, files.length, referenceVideos.length);
  const seconds = parseInt(duration.value, 10);
  if (!Number.isSafeInteger(seconds) || (options.known && !options.seconds.includes(seconds))) {
    throw new Error('Invalid video duration');
  }
  const aspect = request.aspectRatio ?? model.defaultAspectRatio;
  const ratio = videoRatio(aspect);
  if (!model.aspectRatios.some(a => videoRatio(a.value) === ratio) || (options.known && !options.ratios.includes(ratio))) {
    throw new Error('Invalid video aspect ratio');
  }
  if (request.resolution != null && !options.resolutions.includes(request.resolution)) {
    throw new Error('Invalid video resolution');
  }
  const resolution = request.resolution ?? (options.defaultResolution || undefined);
  return { baseUrl, ratio, seconds, duration, resolution, inheritRatio: options.inheritRatio };
}

export async function generateNativeVideo(
  request: SoraGenerateRequest,
  onProgress?: (progress: number) => void,
  resolved?: VideoConfig,
  ownerId?: string
) {
  const config = resolved ?? (request.modelId ? await getVideoModelWithChannel(request.modelId) : null);
  if (!config) throw new Error('Unknown video model');
  const { baseUrl, ratio, seconds, duration, resolution, inheritRatio } = resolveVideoOptions(config, request);
  const { model: { apiModel: model }, channel, effectiveApiKey: apiKey } = config;
  const api = nativeApi({ ...channel, baseUrl, apiKey }, 'video', request.prompt);
  const { prompt, files = [], referenceVideos = [] } = request;
  const image = files[0];
  const result = (url: string) => ({ type: 'sora-video' as const, cost: duration.cost, url });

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
