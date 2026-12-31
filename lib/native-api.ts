import { H3_MODEL } from './minimax-limits';
import { apiBase, supportsProvider, type MediaKind } from './media-providers';
import { fetchWithRetry } from './http-retry';
import { httpFailure, ProviderError, providerException, type ProviderStage } from './provider-error';
import { getNextApiKey } from './image-generator-shared';

type Connection = { id: string; type: string; baseUrl: string; apiKey: string };
export const MEAICC_POLL_MS = 20_000;

export function nativeApi(channel: Connection, kind: MediaKind, prompt?: string) {
  const { type } = channel;
  if (!supportsProvider(type, kind)) throw new Error('Unsupported media provider');
  const base = apiBase(type, channel.baseUrl);
  const keys = channel.apiKey.split(',').map(value => value.trim()).filter(Boolean);
  const key = keys.length === 1 ? keys[0] : getNextApiKey(channel.apiKey, channel.id);
  const headers: Record<string, string> = type === 'gemini'
    ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key };

  const secrets = [...keys, prompt ?? ''].filter(Boolean).sort((a, b) => b.length - a.length);
  function context(url: string, body?: object, readOnly = false) {
    const path = new URL(url).pathname;
    const stage: ProviderStage = body ? (readOnly ? 'status' : 'submit')
      : type === 'meaicc' && url.startsWith(base + '/videos/') ? 'status'
      : path.endsWith('/models') ? 'models'
        : path.endsWith('/content') ? 'content' : 'status';
    return { provider: type, kind, stage, secrets };
  }

  async function send(url: string, body?: object, readOnly = false) {
    if (new URL(url).origin !== new URL(base).origin) throw new Error('Invalid provider origin');
    const form = body instanceof FormData;
    const init = (): RequestInit => ({
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout((body && !readOnly) || url.endsWith('/content') ? 300000 : 30000),
      headers: {
        ...headers,
        ...(type === 'modelscope' ? body
          ? { 'X-ModelScope-Async-Mode': 'true' }
          : url.includes('/tasks/') ? { 'X-ModelScope-Task-Type': 'image_generation' } : {} : {}),
        ...(body && !form ? { 'Content-Type': 'application/json' } : {}),
        ...(type === 'gemini' && url.includes('/interactions') ? { 'Api-Revision': '2026-05-20' } : {}),
      },
      body: form ? body : body ? JSON.stringify(body) : undefined,
    });
    // Never replay creation after an ambiguous timeout or a failed status read.
    const info = context(url, body, readOnly);
    const retry = type === 'meaicc' && info.stage === 'status' && !body
      ? { minDelayMs: MEAICC_POLL_MS, baseDelayMs: 25_000, maxDelayMs: 120_000 }
      : { attempts: body && !readOnly ? 1 : 3 };
    const response = await fetchWithRetry(fetch, url, init, retry)
      .catch(error => { throw providerException(info, error); });
    if (!response.ok) throw await httpFailure(info, response);
    if (info.stage === 'content' && /json|text\/html/i.test(response.headers.get('content-type') ?? '')) {
      throw await httpFailure(info, response);
    }
    return response;
  }

  async function json(url: string, body?: object, readOnly = false, unwrapTask = false) {
    const response = await send(url, body, readOnly);
    const info = context(url, body, readOnly);
    const envelope = await response.json().catch(() => {
      throw new ProviderError(info, '上游返回了无法解析的 JSON', response);
    });
    const data = unwrapTask && !envelope?.error && envelope?.success !== false ? envelope?.task ?? envelope : envelope;
    if (!data || typeof data !== 'object') throw new ProviderError(info, '上游返回了无效的数据结构', response);
    const status = String(data.status ?? data.task_status).toLowerCase();
    if (data.error || data.success === false || ['failed', 'cancelled', 'canceled', 'expired', 'error'].includes(status) ||
        (type === 'meaicc' && /^failed\s*[:：]/.test(status))) {
      throw new ProviderError(info, '上游任务失败，未提供具体原因', response, data);
    }
    return data;
  }
  return { type, base, send, json };
}

export type NativeApi = ReturnType<typeof nativeApi>;

export async function listProviderModels(channel: Connection, kind: MediaKind): Promise<string[]> {
  const keys = Array.from(new Set(channel.apiKey.split(',').map(key => key.trim()).filter(Boolean)));
  if (!keys.length) throw new Error('Missing API Key');
  const all = new Set<string>();
  for (const apiKey of keys) {
    const api = nativeApi({ ...channel, apiKey }, kind);
    for (const id of await listAccountModels(api)) all.add(id);
  }
  return Array.from(all);
}

async function listAccountModels(api: NativeApi) {
  if (api.type === 'minimax') {
    // V2 has a fixed model and no /models endpoint. Validate each key with a read-only request.
    const url = api.base + '/query/video_generation?page_num=1&page_size=1&filter.model=' + H3_MODEL;
    const data = await api.json(url);
    if (!Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.total < 0) {
      throw new Error('Invalid H3 V2 task list response');
    }
    return [H3_MODEL];
  }
  const cloud = api.type === 'vertex';
  const google = api.type === 'gemini' || cloud;
  const root = cloud
    ? api.base.replace(/\/v1(?:beta1)?\/projects\/[^/]+\/locations\/[^/]+$/, '/v1beta1/publishers/google')
    : api.base;
  const url = new URL(root + '/models');
  if (google) url.searchParams.set('pageSize', '100');
  const seen = new Set<string>();
  const ids = new Set<string>();
  for (;;) {
    const data = await api.json(url.href);
    const models = cloud ? data.publisherModels : google ? data.models : data.data;
    if (!Array.isArray(models)) throw new Error('Invalid model list response');
    for (const model of models) {
      const raw = google ? model?.name : model?.id;
      if (typeof raw !== 'string') continue;
      const id = google ? raw.replace(/^(?:publishers\/google\/)?models\//, '') : raw;
      if (id.trim()) ids.add(id);
    }
    const next = google && data.nextPageToken;
    if (!next) break;
    if (seen.has(next) || seen.size >= 100) throw new Error('Invalid model pagination');
    seen.add(next);
    url.searchParams.set('pageToken', next);
  }
  return Array.from(ids);
}

type Image = { mimeType: string; data: string };

export function imageBytes(image: Image) {
  return image.data.replace(/^data:[^;]+;base64,/, '');
}

export function imageUrl(image: Image) {
  return 'data:' + image.mimeType + ';base64,' + imageBytes(image);
}

export function appendImage(form: FormData, field: string, image: Image) {
  const bytes = Buffer.from(imageBytes(image), 'base64');
  form.append(field, new Blob([bytes], { type: image.mimeType }), 'reference.' + image.mimeType.split('/')[1]);
}

export async function waitForMedia(
  read: () => Promise<string | undefined>, intervalMs?: number, timeoutMs = 15 * 60 * 1000
) {
  const deadline = Date.now() + timeoutMs;
  let delay = 1500;
  while (Date.now() < deadline) {
    const url = await read();
    if (url) return url;
    await new Promise(resolve => setTimeout(resolve, intervalMs ?? delay));
    delay = Math.min(6000, delay * 1.5);
  }
  throw new Error('Media generation timed out');
}

export async function googleInteraction(
  api: NativeApi, model: string, prompt: string, images: Image[],
  format: { type: MediaKind } & Record<string, unknown>, videos: Image[] = []
) {
  const url = api.base.replace('/v1/projects/', '/v1beta1/projects/') + '/interactions';
  const input = [
    ...images.map(image => ({ type: 'image', mime_type: image.mimeType, data: imageBytes(image) })),
    ...videos.map(video => ({ type: 'video', mime_type: video.mimeType, data: imageBytes(video) })),
    { type: 'text', text: prompt },
  ];
  const job = await api.json(url, {
    model, input, response_format: format,
    generation_config: format.type === 'video' && videos.length
      ? { video_config: { task: 'reference_to_video' } } : undefined,
  });
  let first = true;
  return waitForMedia(async () => {
    const data = first ? job : await api.json(url + '/' + encodeURIComponent(job.id));
    first = false;
    if (['in_progress', 'queued'].includes(data.status) && job.id) return;
    if (data.status !== 'completed') throw new Error('Google interaction failed');
    for (const step of data.steps ?? []) {
      if (step.type !== 'model_output') continue;
      const output = step.content?.find((part: { type: string }) => part.type === format.type);
      if (output?.data) return 'data:' + output.mime_type + ';base64,' + output.data;
    }
    throw new Error('Missing Google media output');
  });
}
