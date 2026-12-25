import { waitForMedia, type NativeApi } from './native-api';
import { ProviderError } from './provider-error';

const pollIntervalMs = 7_500;

export async function generateMinimaxVideo(
  api: NativeApi,
  body: object,
  onProgress?: (progress: number) => void,
): Promise<Response> {
  // V2 has no idempotency key. Keep creation outside the polling loop.
  const { task_id: id } = await api.json(api.base + '/video_generation', body);
  if (typeof id !== 'string' || !id || id !== id.trim() || id === '.' || id === '..') {
    throw new Error('Missing video job ID');
  }
  const segment = encodeURIComponent(id);
  const query = api.base + '/query/video_generation/' + segment;
  const minutes = 'resolution' in body && body.resolution === '2K' ? 60 : 30;

  // Allow one final query at the provider deadline to read its terminal status.
  const content = await waitForMedia(async () => {
    const task = await api.json(query, undefined, false, true);
    if ((task.id != null && task.id !== id) || (task.modality != null && task.modality !== 'video')) {
      throw new ProviderError({ provider: api.type, kind: 'video', stage: 'status', secrets: [] },
        'Unexpected MiniMax video task');
    }
    if (task.status === 'succeeded') {
      // The same key can download directly. Never forward it to a returned signed URL.
      return api.base + '/videos/' + segment + '/content';
    }
    if (task.status !== 'queued' && task.status !== 'running') {
      throw new ProviderError({ provider: api.type, kind: 'video', stage: 'status', secrets: [] },
        'Unexpected MiniMax task status');
    }
    if (Number.isFinite(task.progress)) onProgress?.(Math.min(99, Math.max(0, Math.floor(task.progress))));
  }, pollIntervalMs, minutes * 60_000 + pollIntervalMs);
  return api.send(content);
}
