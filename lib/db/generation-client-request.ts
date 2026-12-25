import { createHash } from 'node:crypto';
import type { Generation } from '@/types';
import { getAdapter } from './connection';
import { getGenerationStatus } from './generation-lookup-reads';
import { saveGeneration } from './generation-writes';

export function validRequestId(value: unknown) {
  return value === undefined || (typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value));
}

type NewGeneration = Parameters<typeof saveGeneration>[0];

export async function admitGeneration(input: NewGeneration, charge = true): Promise<{
  generation: Generation;
  created: boolean;
}> {
  const requestId = input.params.clientRequestId;
  if (!validRequestId(requestId)) throw new Error('Invalid client request ID');
  if (!requestId) return { generation: await saveGeneration(input, charge), created: true };

  // The primary key is the cross-process reservation. A lost insert rolls back
  // the debit, including when the winner consumed the remaining account balance.
  const kind = input.type === 'sora-video' ? 'video' : 'image';
  const hash = createHash('sha256').update(JSON.stringify([input.userId, kind, requestId])).digest('hex');
  const id = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
  try {
    return { generation: await saveGeneration(input, charge, id), created: true };
  } catch (error) {
    const existing = await getGenerationStatus(id);
    if (!existing || existing.userId !== input.userId) throw error;
    const [rows] = await getAdapter().execute('SELECT prompt, params FROM generations WHERE id = ? AND user_id = ?', [id, input.userId]);
    const record = (rows as { prompt: string; params: string }[])[0];
    if (!record) throw error;
    const params = JSON.parse(record.params) as Generation['params'];
    const fields = ['modelId', 'imageSize', 'size', 'quality', 'duration', 'resolution', 'aspectRatio', 'imageCount', 'videoCount',
      'audioCount', 'frameMode', 'generateAudio', 'sourceGenerationId', 'sourceVideoGenerationId', 'referenceDigest'] as const;
    if (record.prompt !== input.prompt || fields.some(key => params[key] !== input.params[key])) {
      throw new Error('Request ID already used with different parameters');
    }
    return { generation: existing, created: false };
  }
}
