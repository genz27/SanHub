import type { GenerateResult } from '@/types';
import { randomUUID } from 'node:crypto';
import type { ImageGenerateRequest } from './image-generator-shared';
import { resolveImageTarget, type ResolutionMap, type ResolvedImageTarget } from './image-target';
import { normalizePixelSize } from './image-sizing';
import { modelBase, supportsProvider } from './media-providers';
import { nativeApi } from './native-api';
import { getImageModelWithChannel } from './db/image-catalog-runtime';
import { readUpscaleKey } from './db/image-upscale';

export type { ImageGenerateRequest } from './image-generator-shared';
export { resolveImageTarget };
export type { ResolutionMap, ResolvedImageTarget };

type Config = NonNullable<Awaited<ReturnType<typeof getImageModelWithChannel>>>;

// Store the provider UUID with the original admission, before either billable call.
export function upscaleIntent(config: Config, size?: string) {
  return config.upscale?.tiers.some(tier => tier === size) ? { upscaleTaskUUID: randomUUID() } : {};
}

export function checkImageConfig(config: Config) {
  const { channel, model, effectiveApiKey, effectiveBaseUrl } = config;
  if (!model.enabled || !channel.enabled || !supportsProvider(channel.type, 'image') ||
      model.features.upscale || model.features.matting) {
    throw new Error('Image model is unavailable');
  }
  if (!model.apiModel || !effectiveApiKey.split(',').some(key => key.trim())) throw new Error('Missing image model credentials');
  return modelBase(channel.type, 'image', effectiveBaseUrl, model.apiModel);
}

export async function generateImage(request: ImageGenerateRequest, resolved?: Config): Promise<GenerateResult> {
  const config = resolved ?? await getImageModelWithChannel(request.modelId);
  if (!config) throw new Error('Unknown image model');
  const baseUrl = checkImageConfig(config);
  if (!config.upscale) return generateNativeImage(request, config, baseUrl);
  const { tiers, nativeSize } = config.upscale;
  const tier = tiers.find(value => value === request.imageSize);
  if (request.imageSize && request.imageSize !== '1K' && !tier) throw new Error('Unavailable image size');
  if (tier && !request.upscaleTaskUUID) throw new Error('Missing upscale task ID');
  const job = tier && request.upscaleTaskUUID
    ? { tier, taskUUID: request.upscaleTaskUUID, key: await readUpscaleKey(config.channel.id, tier) } : undefined;
  const result = await generateNativeImage({ ...request, imageSize: nativeSize }, config, baseUrl);
  const { finishImage } = await import('./runware-upscale');
  return { ...result, url: await finishImage(result.url, job) };
}

async function generateNativeImage(request: ImageGenerateRequest, config: Config, baseUrl: string): Promise<GenerateResult> {
  const { model, channel, effectiveApiKey: apiKey } = config;
  const id = model.apiModel;
  const target = resolveImageTarget(id, model.resolutions, request.aspectRatio, request.imageSize);
  const size = request.size === 'auto' ? 'auto' : normalizePixelSize(request.size) || normalizePixelSize(target.size);
  const { costPerGeneration: cost } = model;

  const api = nativeApi({ ...channel, baseUrl, apiKey }, 'image', request.prompt);
  if (channel.type === 'modelscope') {
    const { generateWithModelScope } = await import('./image-modelscope');
    return { type: 'zimage-image', url: await generateWithModelScope(api, id, request, size), cost };
  }
  const google = channel.type === 'gemini' || channel.type === 'vertex';
  const url = google
    ? await (await import('./image-gemini')).googleImage(api, id, request)
    : await (await import('./image-openai')).nativeImage(api, id, request, size);
  return { type: channel.type === 'gitee' ? 'gitee-image' : 'gemini-image', url, cost };
}
