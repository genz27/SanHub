import type { MediaKind } from './media-providers';

export type ProviderStage = 'models' | 'submit' | 'status' | 'content' | 'extract';
const stages = { models: '获取模型', submit: '提交生成', status: '查询进度', content: '下载成品', extract: '反推提示词' };
const maxBytes = 16 * 1024;
const controls = new RegExp('[\\p{Cc}\\p{Cf}\\s]+', 'gu');

type Context = {
  provider: string;
  kind: MediaKind;
  stage: ProviderStage;
  secrets: string[];
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

// The same message can be read from history, a service API or a server log.
// Never forward raw payloads, request headers, HTML or arbitrary nested fields.
function safeText(raw: unknown, secrets: string[]): string {
  if (typeof raw !== 'string' || raw.length > 4096) return '';
  let value = raw.trim();
  if (!value || /[<>]|^[\[{]|traceback|stack trace|-----BEGIN |(?:\r?\n)\s*at\s/i.test(value)) return '';
  for (const secret of secrets) {
    if (secret && value.includes(secret)) value = value.replaceAll(secret, '[redacted]');
  }
  value = value.replace(/(?:[a-z]+:\/\/|data:|www\.)\S+|[^\s@]+@[^\s@]+/gi, '[redacted]');
  if (/\b(?:authorization|cookie|bearer|password|secret|private[_ -]?key)\b|(?:api[_ -]?key|token|prompt|signature|access[_ -]?key|secret[_ -]?key|client[_ -]?secret)\s*["']?\s*[:=]/i.test(value)) {
    return '';
  }
  return value
    .replace(/\b(?:sk-|rw_|AIza|gh[pousr]_|eyJ)[\w.+/-]+|[\w+/=-]{40,}|\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[redacted]')
    .replace(controls, ' ').trim().slice(0, 320);
}

function identifier(value: unknown, secrets: string[]) {
  const id = typeof value === 'number' ? String(value) : value;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/.test(id)) return '';
  if (secrets.some(secret => secret && id.includes(secret)) || /^(?:sk-|rw_|AIza|gh[pousr]_|eyJ)/i.test(id)) return '';
  return id;
}

export class ProviderError extends Error {
  readonly httpStatus?: number;
  constructor(context: Context, fallback: string, response?: Response, payload?: unknown) {
    const { provider, kind, stage, secrets } = context;
    const data = record(payload);
    const error = record(data.error);
    const nested = record(error.error);
    const detail = Array.isArray(data.detail) ? data.detail[0] : data.detail;
    const statusDetail = provider === 'meaicc' && typeof data.status === 'string'
      ? /^failed\s*[:：]\s*([\s\S]*)$/i.exec(data.status)?.[1] : undefined;
    const reason = [statusDetail, error.message, error.error_user_msg, error.detail, nested.message,
      detail, record(detail).msg, record(detail).message, data.error_message, data.message, data.error, data.reason, payload]
      .map(value => safeText(value, secrets)).find(Boolean);
    const code = identifier(error.code ?? nested.code ?? data.code ?? data.error_code ?? error.type, secrets);
    const trace = [response?.headers.get('x-request-id'), response?.headers.get('x-fb-trace-id'),
      data.request_id, error.request_id, error.fbtrace_id, data.trace_id, response?.headers.get('cf-ray')]
      .map(value => identifier(value, secrets)).find(Boolean);
    const status = response ? 'HTTP ' + response.status : '';
    const action = stage === 'models' ? stages.models : (kind === 'image' ? '图片' : '视频') + ' · ' + stages[stage];
    const title = [provider === 'meta' ? 'Meta' : provider === 'minimax' ? 'MiniMax H3' : provider, action, status].filter(Boolean).join(' · ');
    super([title, reason || fallback, code && '错误码 ' + code, trace && '请求编号 ' + trace].filter(Boolean).join('\n'));
    this.name = 'ProviderError';
    this.httpStatus = response?.status;
  }
}

export function providerException(context: Context, error: unknown) {
  const name = error instanceof Error ? error.name : '';
  const code = record(record(error).cause).code;
  const reason = name === 'TimeoutError' || name === 'AbortError' ? '上游请求超时' : '无法连接上游服务';
  return new ProviderError(context, reason, undefined,
    typeof code === 'string' && /^(?:E[A-Z_]+|UND_ERR_[A-Z_]+)$/.test(code) ? { code } : undefined);
}

export async function httpFailure(context: Context, response: Response) {
  const reason = response.ok ? '上游未返回视频文件' : '上游未返回可展示的错误详情';
  const fallback = new ProviderError(context, reason, response);
  if (!response.body) return fallback;
  if (Number(response.headers.get('content-length')) > maxBytes ||
      /(?:text\/html|image\/|video\/|octet-stream)/i.test(response.headers.get('content-type') || '')) {
    void response.body.cancel().catch(() => {});
    return fallback;
  }

  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; cancel(); }, 2000);
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        cancel();
        return fallback;
      }
      chunks.push(value);
    }
    if (timedOut) return fallback;
    const text = Buffer.concat(chunks, size).toString('utf8').trim();
    const body = /^[{\[]/.test(text) ? JSON.parse(text) : text;
    return new ProviderError(context, reason, response, body);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

// Keep known local failures distinct from errors on the provider connection.
// Runtime errors can contain SQL, paths or signed URLs and must not be persisted.
const localErrors = new Map([
  ['Invalid PNG result', '图片处理失败，返回的格式或尺寸不符'],
  ['Invalid image output', '图片处理失败，无法读取生成图'],
  ['Image processing busy', '图片处理繁忙，请稍后再试'],
  ['Unavailable image size', '所选尺寸已关闭，请刷新页面'],
  ['Media generation timed out', '查询进度 · 等待上游生成超时'],
  ['Runware processing timed out', '查询进度 · 图片处理服务在 8 分钟内未返回成品'],
  ['Missing video job ID', '提交生成 · 上游未返回视频任务编号'],
  ['Missing image in provider response', '图片生成 · 上游未返回图片内容'],
  ['Missing image in Google response', '图片生成 · Google 未返回图片内容'],
  ['Missing Google media output', '生成结果 · Google 未返回媒体内容'],
  ['Invalid MP4 response', '下载成品 · 上游返回的格式不是 MP4'],
  ['Invalid video size', '下载成品 · 文件为空或超过存储上限'],
  ['Video exceeds storage limit', '保存成品 · 视频超出存储上限'],
  ['Media too large', '保存成品 · 文件超过存储上限'],
  ['Empty video', '下载成品 · 视频文件为空'],
  ['Failed to upload media stream', '保存成品 · 向存储桶传输视频失败'],
]);

export function generationFailure(id: string, kind: MediaKind, error: unknown) {
  const fallback = kind === 'image' ? 'Image generation failed' : 'Video generation failed';
  const message = error instanceof ProviderError ? error.message :
    (error instanceof Error && localErrors.get(error.message)) || fallback;
  console.error('[MediaGeneration]', JSON.stringify({ id, kind, message }));
  return message;
}
