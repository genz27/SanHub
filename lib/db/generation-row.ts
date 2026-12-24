import type { Generation } from '@/types';
import { clientGenerationReferenceUrls, parseStoredReferenceImages } from '@/lib/generation-reference-media';
import { isPostgres } from '../db-adapter';

type GenerationField = 'aspectRatio' | 'modelId' | 'model' | 'modelName' | 'kind' | 'sourceGenerationId' |
  'sourceVideoGenerationId' | 'imageCount' | 'videoCount' | 'referenceImages' | 'videoId' | 'videoChannelId' | 'progress';
type ParamsColumn = 'params' | 'g.params';

// Only project the fields used by this endpoint. params can include private provider URLs.
export function generationField(key: GenerationField, column: ParamsColumn = 'params') {
  if (isPostgres()) return `(NULLIF(${column}, '')::json ->> '${key}')`;
  const expression = `JSON_EXTRACT(${column}, '$.${key}')`;
  return key === 'imageCount' || key === 'videoCount' || key === 'progress' || key === 'referenceImages'
    ? expression : `JSON_UNQUOTE(${expression})`;
}

export function generationMetadataColumns(column: ParamsColumn = 'params') {
  return `
    ${generationField('aspectRatio', column)} AS param_aspect_ratio,
    ${generationField('modelId', column)} AS param_model_id,
    ${generationField('model', column)} AS param_model,
    ${generationField('modelName', column)} AS param_model_name,
    ${generationField('kind', column)} AS param_kind,
    ${generationField('sourceGenerationId', column)} AS param_source_generation_id,
    ${generationField('sourceVideoGenerationId', column)} AS param_source_video_generation_id,
    ${generationField('videoCount', column)} AS param_video_count,
    ${generationField('imageCount', column)} AS param_image_count,
    ${generationField('referenceImages', column)} AS param_reference_images`;
}

export function generationListColumns(
  includeError: boolean,
  includeProgress: boolean,
  includeVideoMeta = true,
  includeUpdatedAt = true
): string {
  return `
  id, type, prompt, cost,
  status${includeError ? `, CASE WHEN status IN ('failed', 'cancelled') THEN error_message END AS error_message` : ''}, created_at${includeUpdatedAt ? ', updated_at' : ''},
  CASE
    WHEN result_url IS NULL OR result_url = '' THEN NULL
    WHEN LEFT(result_url, 5) = 'file:' THEN 'local'
    WHEN LEFT(result_url, 10) = '/cache/s3?' THEN 'bucket'
    WHEN LEFT(result_url, 5) = 'data:' THEN 'embedded'
    ELSE ''
  END AS result_url,
  ${generationMetadataColumns()}
  ${includeVideoMeta ? `,
  CASE
    WHEN type <> 'sora-video' THEN NULL
    ELSE ${generationField('videoId')}
  END AS param_video_id` : ''}
  ${includeProgress ? `, ${generationField('progress')} AS param_progress` : ''}
`;
}

export function mapGenerationListRow(row: any, userId?: string): Generation {
  const rawUrl = row.result_url;
  const progressRaw = row.param_progress;
  const progress = progressRaw === null || progressRaw === undefined ? undefined : Number(progressRaw);
  const storedReferences = parseStoredReferenceImages(row.param_reference_images);
  const imageCount = Math.max(
    storedReferences.length,
    Number(row.param_image_count) || 0
  );
  const referenceImages = clientGenerationReferenceUrls(row.id, storedReferences.length);

  return {
    id: row.id,
    userId: userId ?? row.user_id ?? '',
    type: row.type,
    prompt: row.prompt,
    params: {
      aspectRatio: row.param_aspect_ratio || undefined,
      ...(['local', 'bucket', 'embedded'].includes(rawUrl) ? { previewUrl: `/api/media/${row.id}?preview=1` } : {}),
      modelId: row.param_model_id || undefined,
      model: row.param_model || undefined,
      modelName: row.param_model_name || undefined,
      kind: row.param_kind === 'region-edit' || row.param_kind === 'extract-prompt'
        ? row.param_kind
        : undefined,
      sourceGenerationId: row.param_source_generation_id || undefined,
      sourceVideoGenerationId: row.param_source_video_generation_id || undefined,
      ...(Number(row.param_video_count) > 0 ? { videoCount: Number(row.param_video_count) } : {}),
      videoId: row.param_video_id || undefined,
      ...(imageCount > 0 ? { imageCount } : {}),
      ...(referenceImages.length > 0 ? { referenceImages } : {}),
      ...(Number.isFinite(progress) ? { progress } : {}),
    },
    resultUrl: rawUrl == null ? '' : `/api/media/${row.id}`,
    cost: row.cost,
    status: row.status || 'completed',
    errorMessage: row.error_message || undefined,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at || row.created_at),
  };
}
