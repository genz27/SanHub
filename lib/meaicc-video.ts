import type { SoraGenerateRequest } from '@/types';
import { withMeaiccMedia, type StoredImages } from './meaicc-media';
import { MEAICC_POLL_MS, waitForMedia, type NativeApi } from './native-api';
import { openExternalMedia } from './protected-media';
import { ProviderError } from './provider-error';
import { meaiccProfile } from './meaicc-models';

function failure(stage: 'status' | 'content', message: string, response?: Response) {
  return new ProviderError({ provider: 'meaicc', kind: 'video', stage, secrets: [] }, message, response);
}

async function download(url: string) {
  // The result host is independent of the API origin. No Bearer token or cookies.
  const response = await openExternalMedia(url).catch(() => {
    throw failure('content', '无法访问上游返回的视频地址');
  });
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== 200 || !response.body || response.headers.has('content-range') ||
      (mime && mime !== 'video/mp4' && mime !== 'application/octet-stream')) {
    await response.body?.cancel();
    throw failure('content', '上游未返回完整的 MP4 视频', response);
  }
  // Check the file signature even for octet-stream error pages, without buffering the video.
  const header = Buffer.alloc(8);
  let bytes = 0;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (bytes < header.length) {
        const part = chunk.subarray(0, header.length - bytes);
        header.set(part, bytes);
        bytes += part.length;
        if (bytes === header.length && header.toString('ascii', 4) !== 'ftyp') throw new Error('Invalid MP4 response');
      }
      controller.enqueue(chunk);
    },
    flush() {
      if (bytes < header.length) throw new Error('Invalid MP4 response');
    },
  }));
  const headers = new Headers({ 'Content-Type': 'video/mp4' });
  const length = response.headers.get('content-length');
  if (length && !response.headers.has('content-encoding')) headers.set('Content-Length', length);
  return new Response(body, { headers });
}

export async function generateMeaiccVideo(
  api: NativeApi, model: string, request: SoraGenerateRequest,
  parameters: { resolution: string; duration: number; ratio?: string },
  onProgress?: (progress: number) => void, stored?: StoredImages
) {
  const endpoint = api.base + '/videos';
  // Kling expects the two ordered frames as ordinary reference images.
  const input = meaiccProfile(model)?.pairOnly ? { ...request, frameMode: 'reference' as const } : request;
  const url = await withMeaiccMedia(input, stored, async media => {
    const job = await api.json(endpoint, {
      model,
      input: { prompt: request.prompt, ...(media.length ? { media } : {}) },
      parameters,
    });
    const id = job.task_id;
    if (typeof id !== 'string' || !id || id.length > 256 || /[\s/\\?#]/.test(id) || id === '.' || id === '..') {
      throw new Error('Missing video job ID');
    }
    const query = endpoint + '/' + encodeURIComponent(id);
    // Consume the creation response as the first observation. Even the first GET waits 20 s.
    let submitted = true;
    return waitForMedia(async () => {
      const task = submitted ? job : await api.json(query);
      if (!submitted && (task.task_id ?? task.id ?? id) !== id) {
        throw failure('status', '上游返回了不匹配的视频任务编号');
      }
      submitted = false;
      if (task.status === 'SUCCEEDED') {
        if (typeof task.object !== 'string' || !/^https?:\/\//i.test(task.object)) {
          throw failure('content', '上游未返回视频地址');
        }
        return task.object;
      }
      if (task.status !== 'PENDING' && task.status !== 'RUNNING') {
        throw failure('status', '上游返回了未知的视频任务状态');
      }
      if (Number.isFinite(task.progress)) onProgress?.(Math.min(99, Math.max(0, Math.floor(task.progress))));
    }, MEAICC_POLL_MS);
  });
  return download(url);
}
