import { maxExtractionBytes, maxFrameBytes, maxFrames, type ExtractionMedia } from './extract-prompt';
import { validReference } from './media-input';

const sizeOf: (buffer: Buffer) => { type: string; width: number; height: number } =
  require('next/dist/compiled/image-size');

// The browser submits compressed stills. Never resolve a client-supplied URL or object key.
export function parseExtraction(value: unknown): ExtractionMedia & { requestId: string } {
  const invalid = new Error('请选择有效图片，或提供按时间排列的视频画面');
  if (!value || typeof value !== 'object' || Object.keys(value).some(k =>
    !['kind', 'requestId', 'frames', 'seconds'].includes(k))) throw invalid;
  const { kind, requestId, frames, seconds } = value as ExtractionMedia & { requestId: string };
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,96}$/.test(requestId) ||
      !Array.isArray(frames) || frames.length > maxFrames ||
      (kind === 'image' ? frames.length !== 1 || seconds !== undefined :
        kind !== 'video' || frames.length < 2 || typeof seconds !== 'number' || !Number.isFinite(seconds) ||
        seconds <= 0 || seconds > 86400)) throw invalid;
  let total = 0;
  for (const data of frames) {
    const mimeType = typeof data === 'string' && /^data:(image\/(?:jpeg|webp|png));base64,/.exec(data)?.[1];
    if (!mimeType || !validReference({ mimeType, data })) throw invalid;
    const bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
    total += bytes.length;
    if (bytes.length > maxFrameBytes || total > maxExtractionBytes) throw invalid;
    try {
      const image = sizeOf(bytes);
      const maxEdge = kind === 'image' ? 1536 : 960;
      if (mimeType !== 'image/' + (image.type === 'jpg' ? 'jpeg' : image.type) ||
          !image.width || !image.height || Math.max(image.width, image.height) > maxEdge) throw invalid;
    } catch {
      throw invalid;
    }
  }
  return { kind, requestId, frames, seconds };
}
