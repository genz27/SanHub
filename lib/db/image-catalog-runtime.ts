import type { ChannelType, ImageChannel, ImageModel } from '@/types';
import { withImageCapabilities } from '../image-capabilities';
import { channelTiers, withChannelTiers, type UpscaleTier } from '../image-upscale';
import { getAdapter } from './connection';
import { parseImageFeatures, parseImageResolutions, parseImageStringArray } from './image-catalog-parse';
import { ensureDatabase } from './ready';
import { CacheKeys, CacheTTL, withCache } from '../cache';

export async function getImageModelWithChannel(modelId: string): Promise<{
  model: ImageModel;
  channel: ImageChannel;
  effectiveBaseUrl: string;
  effectiveApiKey: string;
  upscale?: { tiers: UpscaleTier[]; nativeSize?: string };
} | null> {
  return withCache(`${CacheKeys.IMAGE_MODELS}full:${modelId}`, CacheTTL.IMAGE_MODELS, async () => {
    await ensureDatabase();
    const db = getAdapter();

    const [rows] = await db.execute(
      `SELECT
         m.id, m.channel_id, m.name, m.api_model,
         m.base_url AS model_base_url, m.api_key AS model_api_key,
         m.features, m.resolutions, m.aspect_ratios, m.image_sizes, m.default_aspect_ratio, m.default_image_size, m.requires_reference_image, m.allow_empty_prompt,
         m.enabled, m.cost_per_generation,
         c.id AS channel_row_id, c.type AS channel_type,
         c.base_url AS channel_base_url, c.api_key AS channel_api_key,
         c.enabled AS channel_enabled, u.tier_2k, u.tier_4k
       FROM image_models m
       INNER JOIN image_channels c ON c.id = m.channel_id
       LEFT JOIN image_channel_upscale u ON u.channel_id = c.id
       WHERE m.id = ?`,
      [modelId]
    );
    const row = (rows as any[])[0];
    if (!row) return null;

    const model: ImageModel = {
      id: row.id,
      channelId: row.channel_id,
      name: row.name || '',
      description: '',
      apiModel: row.api_model,
      baseUrl: row.model_base_url || undefined,
      apiKey: row.model_api_key || undefined,
      features: parseImageFeatures(row.features),
      aspectRatios: parseImageStringArray(row.aspect_ratios),
      imageSizes: parseImageStringArray(row.image_sizes),
      defaultImageSize: row.default_image_size || undefined,
      resolutions: parseImageResolutions(row.resolutions),
      defaultAspectRatio: row.default_aspect_ratio || '1:1',
      requiresReferenceImage: Boolean(row.requires_reference_image),
      allowEmptyPrompt: Boolean(row.allow_empty_prompt),
      highlight: false,
      enabled: Boolean(row.enabled),
      costPerGeneration: row.cost_per_generation ?? 10,
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    };
    const channel: ImageChannel = {
      id: row.channel_row_id,
      name: '',
      type: row.channel_type as ChannelType,
      baseUrl: row.channel_base_url || '',
      apiKey: row.channel_api_key || '',
      enabled: Boolean(row.channel_enabled),
      createdAt: 0,
      updatedAt: 0,
    };

    const native = withImageCapabilities(channel.type, model.apiModel, model);
    const tiers = channelTiers(native, row);
    return {
      model: withChannelTiers(native, tiers),
      upscale: tiers.length ? { tiers, nativeSize: native.imageSizes?.[0] } : undefined,
      channel,
      effectiveBaseUrl: model.baseUrl || channel.baseUrl,
      effectiveApiKey: model.apiKey || channel.apiKey,
    };
  });
}
