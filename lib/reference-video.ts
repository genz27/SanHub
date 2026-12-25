import { getAdapter } from './db/connection';
import { ensureDatabase } from './db/ready';
import { validReference, type ReferenceImage } from './media-input';
import { streamMediaFile } from './media-stream';
import { readResponseBuffer } from './safe-fetch';
import { bucketPointer, fetchBucketObject } from './s3-cache';
import { VideoInputError, type VideoSource } from './video-upload';
import { formatUploadLimit } from './video-references';

const idPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const mediaPath = '/api/media/';

function sourceId(value: unknown, image: boolean) {
  if (typeof value === 'string' && (!image || value.startsWith(mediaPath))) {
    const id = image ? value.slice(mediaPath.length) : value;
    if (idPattern.test(id)) return id;
  }
  throw new VideoInputError(image ? '参考图必须来自本站作品' : '参考视频必须来自本站作品');
}

function checkCount(expected: unknown, actual: number, label: string) {
  if (expected === undefined) return;
  const count = typeof expected === 'string' && /^\d+$/.test(expected) ? Number(expected) : expected;
  if (!Number.isSafeInteger(count) || count !== actual) {
    throw new VideoInputError(label + '数量与提交时不一致，实际收到 ' + actual + ' 个，请重新选择素材');
  }
}

export function referenceSources(body: {
  referenceImageUrl?: unknown; referenceVideoId?: unknown; expectedImageCount?: unknown; expectedVideoCount?: unknown;
  referenceVideoUrl?: unknown; expectedAudioCount?: unknown;
}, images: number, videos: number, audios = 0) {
  if (body.referenceVideoUrl !== undefined) throw new VideoInputError('参考视频必须来自本站作品');
  if (['reference_images', 'reference_videos', 'reference_audios', 'referenceAudioUrl', 'audio_url', 'input_reference', 'referenceId', 'previous_video'].some(key => key in body)) {
    throw new VideoInputError('无法识别参考素材字段，请使用创作页上传或选择本站作品');
  }
  const inlineImage = typeof body.referenceImageUrl === 'string' && body.referenceImageUrl.startsWith('data:')
    ? body.referenceImageUrl : undefined;
  const sourceGenerationId = body.referenceImageUrl === undefined || inlineImage ? undefined : sourceId(body.referenceImageUrl, true);
  const sourceVideoGenerationId = body.referenceVideoId === undefined ? undefined : sourceId(body.referenceVideoId, false);
  const imageCount = images + Number(!!sourceGenerationId || !!inlineImage);
  const videoCount = videos + Number(!!sourceVideoGenerationId);
  checkCount(body.expectedImageCount, imageCount, '参考图');
  checkCount(body.expectedVideoCount, videoCount, '参考视频');
  checkCount(body.expectedAudioCount, audios, '参考音频');
  return { sourceGenerationId, sourceVideoGenerationId, imageCount, videoCount, inlineImage };
}

// Read the authorized original directly. Never forward session cookies, client
// range headers, redirects or arbitrary upstream URLs to storage.
async function privateMedia(id: string, userId: string, video: boolean, remaining: number, signal: AbortSignal, cap?: number) {
  const unavailable = new VideoInputError(video ? '参考视频不可用或无权访问' : '参考图不可用或无权访问');
  const tooLarge = new VideoInputError(cap && remaining >= cap
    ? '单段参考视频不能超过 ' + formatUploadLimit(cap) : '参考素材合计大小超限');
  if (remaining <= 0) throw tooLarge;
  const limit = Math.min(remaining, cap ?? remaining);
  await ensureDatabase();
  const kind = video ? "g.type = 'sora-video'" : "g.type IN ('sora-image','gemini-image','zimage-image','gitee-image')";
  const [rows] = await getAdapter().execute(
    `SELECT g.result_url FROM generations g JOIN users u ON u.id = ? AND u.disabled = 0
     WHERE g.id = ? AND g.status = 'completed' AND ${kind}
       AND (g.user_id = u.id OR u.role = 'admin')`,
    [userId, id]
  );
  const value = (rows as { result_url?: string }[])[0]?.result_url;
  if (!value) throw unavailable;
  const accepted = video ? /^video\/(mp4|quicktime)$/ : /^image\/(png|jpeg|webp)$/;
  if (value.startsWith('data:')) {
    const head = /^data:([^;,]+);base64,/.exec(value);
    if (!head || !accepted.test(head[1])) throw unavailable;
    const data = value.slice(head[0].length);
    if (Buffer.byteLength(data, 'base64') > limit) throw tooLarge;
    if (!data.length || data.length % 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) throw unavailable;
    return { type: head[1], buffer: Buffer.from(data, 'base64') };
  }
  const request = new Request('https://sanhub.invalid/api/media/' + id, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]), redirect: 'error',
  });
  try {
    const pointer = value.startsWith('/cache/s3?') && bucketPointer(value, id);
    const local = value.startsWith('file:' + id + '.') || value.startsWith('file:' + id + '-');
    const response = pointer ? await fetchBucketObject(pointer, request)
      : local ? await streamMediaFile(request, value, id) : null;
    if (!response) throw unavailable;
    let type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
    if (pointer && type === 'application/octet-stream' && video && /\.mp4$/i.test(pointer.key)) type = 'video/mp4';
    if (response.status !== 200 || response.redirected || response.headers.has('location') || !accepted.test(type)) {
      await response.body?.cancel();
      throw unavailable;
    }
    const buffer = await readResponseBuffer(response, limit);
    if (!buffer.length) throw unavailable;
    return { type, buffer };
  } catch (error) {
    if (error instanceof Error && error.message === 'Response too large') throw tooLarge;
    throw unavailable;
  }
}

export async function addStoredReferences(
  sources: ReturnType<typeof referenceSources>, images: ReferenceImage[], videos: VideoSource[],
  options: { userId: string; signal: AbortSignal; maxBytes: number; maxImageBytes: number; maxVideoBytes?: number; bytes: number },
  extras: string[] = []
) {
  let { bytes } = options;
  const { userId, signal, maxImageBytes, maxBytes } = options;
  const loadImage = async (id: string) => {
    const image = await privateMedia(id, userId, false, Math.min(maxImageBytes, maxBytes - bytes), signal);
    return { mimeType: image.type, data: 'data:' + image.type + ';base64,' + image.buffer.toString('base64') };
  };
  const reused: ReferenceImage[] = [];
  if (sources.sourceGenerationId) {
    const image = await loadImage(sources.sourceGenerationId);
    reused.push(image);
    bytes += Buffer.byteLength(image.data.slice(image.data.indexOf(',') + 1), 'base64');
  }
  for (const url of sources.inlineImage ? [sources.inlineImage, ...extras] : extras) {
    const inline = /^data:(image\/[^;,]+);base64,/.exec(url);
    const image = inline ? { mimeType: inline[1], data: url } : await loadImage(sourceId(url, true));
    const size = Buffer.byteLength(image.data.slice(image.data.indexOf(',') + 1), 'base64');
    if (!validReference(image) || size > maxImageBytes || bytes + size > maxBytes) throw new VideoInputError('参考图无效或过大');
    bytes += size;
    reused.push(image);
  }
  images.unshift(...reused);
  if (sources.sourceVideoGenerationId) {
    const { type, buffer } = await privateMedia(
      sources.sourceVideoGenerationId, userId, true, maxBytes - bytes, signal, options.maxVideoBytes
    );
    videos.unshift({ type, buffer, size: buffer.length });
    bytes += buffer.length;
  }
  return bytes;
}
