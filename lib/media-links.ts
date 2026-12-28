import type { Generation, GenerationParams } from '@/types';
import { getAdapter } from './db/connection';
import { generationField } from './db/generation-row';
import { ensureDatabase } from './db/ready';
import { parseStoredReferenceImages } from './generation-reference-media';
import { createR2Signer } from './r2-direct';

type Signer = NonNullable<Awaited<ReturnType<typeof createR2Signer>>>;
type Item = Pick<Generation, 'id' | 'resultUrl' | 'params'>;
type Row = {
  id: string; result: string | null; refs: unknown;
  image_id: string | null; image_pointer: string | null;
  video_id: string | null; video_pointer: string | null;
};

export const maxLinkBatch = 100;
export const validMediaId = /^[a-zA-Z0-9_-]{1,128}$/;

async function authorizedRows(viewerId: string, ids: string[]) {
  if (!viewerId || !ids.length || ids.length > maxLinkBatch || !ids.every(id => validMediaId.test(id))) return [];
  await ensureDatabase();
  // Recheck the live account and each source at issuance, even for a cached feed.
  // Only internal bucket pointers can leave the query. Never select inline files.
  const [rows] = await getAdapter().execute(
    `SELECT g.id,
       CASE WHEN g.status <> 'completed' OR g.result_url IS NULL OR g.result_url = '' THEN NULL
            WHEN LEFT(g.result_url, 10) = '/cache/s3?' THEN g.result_url ELSE 'local' END AS result,
       ${generationField('referenceImages', 'g.params')} AS refs,
       img.id AS image_id, CASE WHEN LEFT(img.result_url, 10) = '/cache/s3?' THEN img.result_url END AS image_pointer,
       vid.id AS video_id, CASE WHEN LEFT(vid.result_url, 10) = '/cache/s3?' THEN vid.result_url END AS video_pointer
     FROM generations g
     JOIN users u ON u.id = ? AND u.disabled = 0 AND (u.id = g.user_id OR u.role = 'admin')
     LEFT JOIN generations img ON img.id = ${generationField('sourceGenerationId', 'g.params')}
       AND img.status = 'completed' AND (img.user_id = u.id OR u.role = 'admin')
     LEFT JOIN generations vid ON vid.id = ${generationField('sourceVideoGenerationId', 'g.params')}
       AND vid.status = 'completed' AND (vid.user_id = u.id OR u.role = 'admin')
     WHERE g.id IN (${ids.map(() => '?').join(',')})`,
    [viewerId, ...ids]
  );
  return rows as Row[];
}

async function linksForRow(row: Row, signer: Signer | null): Promise<Item> {
  const params: GenerationParams = {};
  const legacy = '/api/media/' + encodeURIComponent(row.id);
  const refs = parseStoredReferenceImages(row.refs);
  const sign = (value: string | null, id: string | null, variant: 'original' | 'preview' | 'download') =>
    value && id && signer ? signer.sign(value, id, variant) : null;
  const [original, preview, download, image, video, videoDownload, inputs] = await Promise.all([
    sign(row.result, row.id, 'original'), sign(row.result, row.id, 'preview'), sign(row.result, row.id, 'download'),
    sign(row.image_pointer, row.image_id, 'original'), sign(row.video_pointer, row.video_id, 'original'),
    sign(row.video_pointer, row.video_id, 'download'),
    Promise.all(refs.map((value, index) => sign(value, row.id + '-ref-' + index, 'original'))),
  ]);
  if (original && preview && download) {
    params.previewUrl = preview;
    params.downloadUrl = download;
  }
  if (row.image_id) params.sourceImageUrl = image || '/api/media/' + encodeURIComponent(row.image_id);
  if (row.video_id) params.sourceVideoUrl = video || '/api/media/' + encodeURIComponent(row.video_id);
  if (video && videoDownload) params.sourceVideoDownloadUrl = videoDownload;
  if (inputs.length) params.referenceImages = inputs.map((url, i) => url || legacy + '?input=' + i);
  if (signer && (original || image || video || inputs.some(Boolean))) params.mediaExpiresAt = signer.expiresAt;
  return { id: row.id, resultUrl: original || (row.result ? legacy : ''), params };
}

export async function renewMediaLinks(viewerId: string, ids: string[]): Promise<Item[]> {
  const rows = await authorizedRows(viewerId, ids);
  if (!rows.length) return [];
  const signer = await createR2Signer();
  return Promise.all(rows.map(row => linksForRow(row, signer)));
}

// Only project short-lived links at the response boundary. Shared database caches
// must keep stable, authenticated paths and must not be mutated by this step.
export async function withMediaLinks<T extends Item>(items: T[], viewerId: string): Promise<T[]> {
  if (!process.env.R2_EDGE_BUCKET || !items.length) return items;
  const ids = items.filter(g => g.resultUrl || g.params.referenceImages?.length ||
    g.params.sourceGenerationId || g.params.sourceVideoGenerationId).map(g => g.id);
  if (!ids.length) return items;
  const links = new Map((await renewMediaLinks(viewerId, ids)).map(item => [item.id, item]));
  return items.map(item => {
    const fresh = links.get(item.id);
    if (!fresh?.params.mediaExpiresAt) return item;
    return { ...item, resultUrl: fresh.resultUrl, params: { ...item.params, ...fresh.params } };
  });
}
