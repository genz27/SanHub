import type {
  SafeVideoModel,
  VideoChannelType,
} from '@/types';
import { getAdapter } from './connection';
import {
  parseVideoAspectRatios,
  parseVideoConfigObject,
  parseVideoDurations,
  parseVideoFeatures,
} from './video-catalog-parse';
import { ensureDatabase } from './ready';
import { videoReferenceLimits } from '../video-references';
import { modelBase, supportsProvider } from '../media-providers';
import { CacheKeys, CacheTTL, withCache } from '../cache';

export {
  parseVideoAspectRatios,
  parseVideoConfigObject,
  parseVideoDurations,
  parseVideoFeatures,
} from './video-catalog-parse';

export async function getSafeVideoModels(enabledOnly = false): Promise<SafeVideoModel[]> {
  return withCache(
    `${CacheKeys.VIDEO_MODELS}${enabledOnly ? 'enabled' : 'all'}`,
    CacheTTL.VIDEO_MODELS,
    async () => {
      await ensureDatabase();
      const db = getAdapter();
      const where = enabledOnly
        ? 'WHERE m.enabled = 1 AND c.enabled = 1'
        : '';
      const [rows] = await db.execute(
        `SELECT
           m.id, m.channel_id, m.name, m.description, m.api_model, m.features,
           m.aspect_ratios, m.durations, m.highlight, m.default_aspect_ratio, m.default_duration,
           c.type AS channel_type,
           COALESCE(NULLIF(m.base_url, ''), c.base_url) AS effective_base,
           CASE WHEN COALESCE(NULLIF(m.api_key, ''), c.api_key, '') = '' THEN 0 ELSE 1 END AS has_key
           ${enabledOnly ? '' : ', m.enabled, m.video_config_object'}
         FROM video_models m
         INNER JOIN video_channels c ON c.id = m.channel_id
         ${where}
         ORDER BY m.sort_order ASC, m.created_at ASC`
      );

      return (rows as any[]).filter(row => {
        if (!enabledOnly) return true;
        if (!row.has_key) return false;
        try {
          modelBase(row.channel_type, 'video', row.effective_base ?? '', row.api_model);
          return true;
        } catch {
          return false;
        }
      }).filter(row => supportsProvider(row.channel_type, 'video'))
        .map((row): SafeVideoModel => ({
          channelType: row.channel_type as VideoChannelType,
          id: row.id,
          channelId: row.channel_id,
          name: row.name,
          description: row.description || '',
          apiModel: row.api_model,
          features: {
            ...parseVideoFeatures(row.features),
            videoToVideo: videoReferenceLimits(row.channel_type, row.api_model).videos > 0,
          },
          aspectRatios: parseVideoAspectRatios(row.aspect_ratios),
          durations: parseVideoDurations(row.durations),
          defaultAspectRatio: row.default_aspect_ratio || 'landscape',
          defaultDuration: row.default_duration || '8s',
          videoConfigObject: enabledOnly ? undefined : parseVideoConfigObject(row.video_config_object),
          highlight: Boolean(row.highlight),
          enabled: enabledOnly ? true : Boolean(row.enabled),
        }));
    }
  );
}

