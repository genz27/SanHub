import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { fetchExternalBuffer, readResponseBuffer } from './safe-fetch';
import type { UpscaleTier } from './image-upscale';
import { ProviderError, providerException } from './provider-error';

const run = promisify(execFile);
const maxSource = 32 * 1024 * 1024;
const maxResponse = 96 * 1024 * 1024;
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

type Job = { tier: UpscaleTier; key: string };
type Item = { taskUUID?: string; status?: string; imageBase64Data?: string; code?: string; message?: string };

async function upscale(png: Buffer, key: string, factor: number) {
  const taskUUID = randomUUID();
  const task = {
    taskType: 'upscale', taskUUID, model: 'runware:504@1',
    inputs: { image: prefix + png.toString('base64') }, upscaleFactor: factor,
    outputType: 'base64Data', outputFormat: 'PNG', includeCost: true,
  };
  const signal = AbortSignal.timeout(200000);
  for (let poll = 0; poll <= 15; poll++) {
    if (poll) await wait(Math.min(5000, 1000 * 2 ** poll), undefined, { signal });
    const context = { kind: 'image' as const, stage: poll ? 'status' as const : 'submit' as const,
      provider: 'Runware', secrets: [key] };
    // Only read status after submission. A second upscale POST would incur a second charge.
    const response = await fetch('https://api.runware.ai/v1', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify([poll ? { taskType: 'getResponse', taskUUID } : task]),
    }).catch(error => { throw providerException(context, error); });
    if (poll && (response.status === 429 || response.status === 503) && poll < 15) {
      await response.body?.cancel();
      continue;
    }
    const raw = await readResponseBuffer(response, response.ok ? maxResponse : 16384);
    let body: { data?: Item[]; errors?: Item[] };
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new ProviderError(context, '图片处理服务返回无效响应', response);
    }
    const item = Array.isArray(body?.data) && body.data.find(row => row?.taskUUID === taskUUID);
    const failure = body?.errors?.[0];
    if (!response.ok || failure || !item || item.status === 'error') {
      throw new ProviderError(context, '图片处理失败', response, failure || item);
    }
    if (item.status === 'processing') continue;
    if (typeof item.imageBase64Data !== 'string') throw new Error('Invalid PNG result');
    return Buffer.from(item.imageBase64Data, 'base64');
  }
  throw new Error('Media generation timed out');
}

const queue: Array<() => void> = [];
let active = 0;

export async function finishImage(url: string, job?: Job) {
  if (active >= 2) {
    if (queue.length >= 24) throw new Error('Image processing busy');
    await new Promise<void>(resolve => queue.push(resolve));
  } else active++;
  try {
    const source = await preparePng(url, !!job);
    const size = pngSize(source);
    if (!size || (job && Math.max(size.width, size.height) !== 1024)) throw new Error('Invalid image output');
    if (!job) return prefix + source.toString('base64');
    const factor = job.tier === '4K' ? 4 : 2;
    const result = await upscale(source, job.key, factor);
    const actual = pngSize(result);
    if (!actual || actual.width !== size.width * factor || actual.height !== size.height * factor) {
      throw new Error('Invalid PNG result');
    }
    return prefix + result.toString('base64');
  } finally {
    const next = queue.shift();
    if (next) next();
    else active--;
  }
}
