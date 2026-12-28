import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { fetchExternalBuffer, readResponseBuffer } from './safe-fetch';
import { fetchWithRetry } from './http-retry';
import type { UpscaleTier } from './image-upscale';
import { ProviderError, providerException } from './provider-error';

const run = promisify(execFile);
const maxSource = 32 * 1024 * 1024;
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const end = Buffer.from('0000000049454e44ae426082', 'hex');
const prefix = 'data:image/png;base64,';

function pngSize(bytes: Buffer) {
  if (bytes.length < 57 || !bytes.subarray(0, 8).equals(signature) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      !bytes.subarray(-12).equals(end)) return;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width * height > 16777216 || Math.max(width, height) > 8192) return;
  return { width, height };
}

async function sourceBytes(url: string) {
  if (/^https?:\/\//i.test(url)) {
    const result = await fetchExternalBuffer(url, { maxBytes: maxSource, timeoutMs: 30000, maxRedirects: 0 });
    return result.buffer;
  }
  const match = /^data:image\/(?:webp|jpeg|png);base64,/i.exec(url);
  if (!match || url.length > (maxSource * 4 / 3) + 100) throw new Error('Invalid image output');
  return Buffer.from(url.slice(match[0].length), 'base64');
}

// The gateway sometimes returns 1254px for a 1024px square. Normalize the long
// edge before the paid operation so the returned PNG can be stored verbatim.
async function preparePng(url: string, normalize: boolean) {
  const raw = await sourceBytes(url);
  const original = pngSize(raw);
  if (original && (!normalize || Math.max(original.width, original.height) === 1024)) return raw;
  const job = run(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-v', 'error', '-nostdin', '-xerror', '-max_alloc', '134217728', '-max_pixels', '16777216',
    '-protocol_whitelist', 'pipe', '-format_whitelist', 'png_pipe,jpeg_pipe,webp_pipe',
    '-threads', '1', '-filter_threads', '1', '-i', 'pipe:0', '-map', '0:v:0', '-frames:v', '1',
    ...(normalize ? ['-vf', 'scale=1024:1024:force_original_aspect_ratio=decrease:flags=lanczos'] : []),
    '-threads', '1', '-c:v', 'png', '-compression_level', '3', '-f', 'image2pipe', 'pipe:1',
  ], { timeout: 20000, maxBuffer: maxSource, encoding: 'buffer', windowsHide: true, killSignal: 'SIGKILL' });
  job.child.stdin?.on('error', () => {});
  job.child.stdin?.end(raw);
  return (await job).stdout;
}

type Job = { tier: UpscaleTier; taskUUID: string; key: string };
type Item = { taskUUID?: string; status?: string; imageURL?: string; code?: string; message?: string };
type Envelope = { data?: Item[]; errors?: Item[] };

async function downloadPng(value: string) {
  const url = new URL(value);
  if (url.origin !== 'https://im.runware.ai' || url.username || url.password) throw new Error('Invalid PNG result');
  // Only the task API gets the bearer token. The short-lived CDN URL stays on the server.
  const signal = AbortSignal.timeout(45000);
  const response = await fetchWithRetry(fetch, url.href, (): RequestInit => ({
    method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit', signal,
  }), { attempts: 2 });
  if (response.status !== 200 || !/^image\/png(?:;|$)/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel();
    throw new Error('Invalid PNG result');
  }
  return readResponseBuffer(response, 72 * 1024 * 1024);
}

// Keep the queues bounded by finishImage. Never hold an image buffer slot while polling.
function imageQueue() {
  const queue: Array<() => void> = [];
  let active = 0;
  return async function runLimited<T>(work: () => Promise<T>) {
    if (active >= 2) await new Promise<void>(resolve => queue.push(resolve));
    else active++;
    try {
      return await work();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  };
}

const prepare = imageQueue();
const submit = imageQueue();
// A short-lived result must not wait behind uploads or FFmpeg.
const download = imageQueue();
const initialWindow = 200_000;
const processingWindow = 8 * 60_000;

async function upscale(png: Buffer, { key, taskUUID }: Job, factor: number) {
  const started = Date.now();
  let deadline = started + initialWindow;
  let lastError: ProviderError | undefined;
  let retryAfter = 0;
  for (let poll = 0; Date.now() < deadline; poll++) {
    if (poll) {
      const delay = Date.now() - started >= initialWindow ? 10_000 : Math.min(5000, 1000 * 2 ** (poll - 1));
      await wait(Math.min(deadline - Date.now(), Math.max(retryAfter, delay)));
      if (Date.now() >= deadline) break;
      retryAfter = 0;
    }
    const context = { kind: 'image' as const, stage: poll ? 'status' as const : 'submit' as const,
      provider: 'Runware', secrets: [key] };
    // Even a lost submission response must only lead to read-only queries for the same UUID.
    const send = async () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Media generation timed out');
      const payload = poll ? { taskType: 'getResponse', taskUUID } : {
        taskType: 'upscale', taskUUID, model: 'runware:504@1',
        inputs: { image: prefix + png.toString('base64') }, upscaleFactor: factor,
        deliveryMethod: 'async', outputType: 'URL', outputFormat: 'PNG', ttl: 60, includeCost: true,
      };
      const response = await fetch('https://api.runware.ai/v1', {
        method: 'POST', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.timeout(Math.min(remaining, poll ? 15_000 : 45_000)),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify([payload]),
      });
      return { response, raw: await readResponseBuffer(response, 128 * 1024) };
    };
    let response: Response;
    let raw: Buffer;
    try {
      ({ response, raw } = poll ? await send() : await submit(send));
    } catch (error) {
      lastError = providerException(context, error);
      continue;
    }

    let body: Envelope = {};
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      // Preserve a gateway's HTTP status even when it returned HTML.
      if (response.ok) {
        lastError = new ProviderError(context, '图片处理服务返回无效响应', response);
        continue;
      }
    }
    const item = Array.isArray(body?.data) ? body.data.find(row => row?.taskUUID === taskUUID) : undefined;
    const failure = body?.errors?.[0];
    if (!response.ok || failure || item?.status === 'error') {
      const error = new ProviderError(context, '图片处理失败', response, failure || item);
      const code = failure?.code ?? item?.code;
      if (code === 'taskNotFound' && poll) {
        if (poll <= 4) continue;
        throw lastError ?? error;
      }
      // A timeout at submission may hide a queued job. A failed job returned by polling is terminal.
      const timedOut = code === 'failedTaskTimeout' || code === 'timedOutTask';
      const terminal = failure?.status === 'error' || item?.status === 'error' || timedOut;
      const gateway = response.status === 408 || response.status >= 500;
      const recoverSubmit = !poll && (timedOut || (gateway && !failure && !item));
      const recoverPoll = poll && !terminal && (gateway || response.status === 429);
      if (recoverSubmit || recoverPoll) {
        lastError = error;
        retryAfter = Math.max(0, Number(response.headers.get('retry-after')) || 0) * 1000;
        continue;
      }
      throw error;
    }
    if (!item) throw new ProviderError(context, '未收到匹配的图片任务编号', response);
    lastError = undefined;
    // The initial acknowledgement can contain only taskType and taskUUID.
    if (item.status === 'processing') {
      // Only an explicit acknowledgement of work extends the original deadline, once.
      deadline = started + processingWindow;
      continue;
    }
    if (!poll && !item.status && !item.imageURL) continue;
    if (typeof item.imageURL !== 'string') throw new Error('Invalid PNG result');
    const url = item.imageURL;
    return download(() => downloadPng(url));
  }
  throw lastError ?? new Error('Runware processing timed out');
}

let outstanding = 0;

export async function finishImage(url: string, job?: Job) {
  if (outstanding >= 26) throw new Error('Image processing busy');
  outstanding++;
  try {
    const source = await prepare(() => preparePng(url, !!job));
    const size = pngSize(source);
    if (!size || (job && Math.max(size.width, size.height) !== 1024)) throw new Error('Invalid image output');
    if (!job) return prefix + source.toString('base64');
    const factor = job.tier === '4K' ? 4 : 2;
    const result = await upscale(source, job, factor);
    const actual = pngSize(result);
    if (!actual || actual.width !== size.width * factor || actual.height !== size.height * factor) {
      throw new Error('Invalid PNG result');
    }
    return prefix + result.toString('base64');
  } finally {
    outstanding--;
  }
}
