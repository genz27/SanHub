import type { Generation } from '@/types';
import { parseStoredReferenceImages } from '@/lib/generation-reference-media';
import { getAdapter } from './connection';
import {
  generationMediaCacheKey,
  generationStatusCacheKey,
} from './generation-cache';
import { mapGenerationListRow } from './generation-row';
import { ensureDatabase } from './ready';
import { CacheTTL, withCache } from '../cache';

export async function getPendingGenerationsCount(userId: string): Promise<number> {
  await ensureDatabase();
  const [rows] = await getAdapter().execute(
    `SELECT COUNT(1) AS count FROM generations WHERE user_id = ? AND status IN ('pending', 'processing')`,
    [userId]
  );
  return Number((rows as { count: number }[])[0]?.count || 0);
}

export type GenerationCancelTarget = {
  id: string;
  userId: string;
  status: Generation['status'];
  cost: number;
};

export async function getGenerationCancelTarget(id: string): Promise<GenerationCancelTarget | null> {
  await ensureDatabase();
  const db = getAdapter();

  const [rows] = await db.execute(
    'SELECT id, user_id, status, cost FROM generations WHERE id = ?',
    [id]
  );
  const gens = rows as any[];
  if (gens.length === 0) return null;

  const row = gens[0];
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status || 'pending',
    cost: Number(row.cost) || 0,
  };
}

export type GenerationMediaRecord = {
  id: string;
  userId: string;
  type: Generation['type'];
  resultUrl: string;
  videoId?: string;
  videoChannelId?: string;
  referenceImages: string[];
};

export async function getGenerationMedia(id: string): Promise<GenerationMediaRecord | null> {
  return withCache(
    generationMediaCacheKey(id),
    media => media.resultUrl && !media.resultUrl.startsWith('data:') ? CacheTTL.USER_GENERATIONS : 0,
    () => readGenerationMedia(id)
  );
}

async function readGenerationMedia(id: string): Promise<GenerationMediaRecord | null> {
  await ensureDatabase();
  const db = getAdapter();

  const [rows] = await db.execute(
    `SELECT
       id, user_id, type, result_url,
       CASE
         WHEN type <> 'sora-video' THEN NULL
         ELSE JSON_UNQUOTE(JSON_EXTRACT(params, '$.videoId'))
       END AS param_video_id,
       CASE
         WHEN type <> 'sora-video' THEN NULL
         ELSE JSON_UNQUOTE(JSON_EXTRACT(params, '$.videoChannelId'))
       END AS param_video_channel_id,
       JSON_EXTRACT(params, '$.referenceImages') AS param_reference_images
     FROM generations WHERE id = ?`,
    [id]
  );

  const gens = rows as any[];
  if (gens.length === 0) return null;

  const row = gens[0];
  const record: GenerationMediaRecord = {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    resultUrl: row.result_url || '',
    videoId: row.param_video_id || undefined,
    videoChannelId: row.param_video_channel_id || undefined,
    referenceImages: parseStoredReferenceImages(row.param_reference_images),
  };

  return record;
}

export async function getGenerationStatus(id: string): Promise<Generation | null> {
  return withCache(
    generationStatusCacheKey(id),
    (generation) =>
      generation.status === 'pending' || generation.status === 'processing'
        ? CacheTTL.GENERATION_STATUS
        : CacheTTL.USER_GENERATIONS,
    async () => {
      await ensureDatabase();
      const db = getAdapter();

      const [rows] = await db.execute(
        `SELECT
           id, user_id, type, status,
           CASE WHEN status = 'completed' THEN cost END AS cost,
           created_at, updated_at,
           CASE
             WHEN status IN ('failed', 'cancelled') THEN error_message
           END AS error_message,
           CASE
             WHEN status <> 'completed' THEN NULL
             WHEN result_url IS NULL OR result_url = '' THEN NULL
             WHEN LEFT(result_url, 8) = 'https://' OR LEFT(result_url, 7) = 'http://' THEN result_url
             ELSE ''
           END AS result_url,
           CASE
             WHEN status IN ('pending', 'processing') THEN JSON_EXTRACT(params, '$.progress')
           END AS param_progress,
           JSON_UNQUOTE(JSON_EXTRACT(params, '$.modelId')) AS param_model_id,
           JSON_UNQUOTE(JSON_EXTRACT(params, '$.model')) AS param_model,
           JSON_UNQUOTE(JSON_EXTRACT(params, '$.modelName')) AS param_model_name,
           JSON_UNQUOTE(JSON_EXTRACT(params, '$.kind')) AS param_kind,
           JSON_UNQUOTE(JSON_EXTRACT(params, '$.sourceGenerationId')) AS param_source_generation_id,
           JSON_EXTRACT(params, '$.imageCount') AS param_image_count,
           JSON_EXTRACT(params, '$.referenceImages') AS param_reference_images
         FROM generations WHERE id = ?`,
        [id]
      );

      const gens = rows as any[];
      if (gens.length === 0) return null;

      return mapGenerationListRow(gens[0]);
    }
  );
}
