import { maxExtractionBytes, maxFrameBytes, maxFrames, type ExtractionMedia } from './extract-prompt';
import { MAX_VIDEO_INPUT_BYTES } from './video-references';

export type ExtractionSource = { url: string; kind: 'video' | 'image' };

function waitFor(element: HTMLImageElement | HTMLVideoElement, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = () => {
      clearTimeout(timer);
      element.removeEventListener(event, done);
      element.removeEventListener('error', fail);
      signal.removeEventListener('abort', fail);
    };
    function done() { cleanup(); resolve(); }
    function fail() { cleanup(); reject(new Error('无法读取素材，请检查格式或重新选择文件')); }
    const timer = setTimeout(fail, 15000);
    element.addEventListener(event, done);
    element.addEventListener('error', fail);
    signal.addEventListener('abort', fail);
  });
}

async function snapshot(element: HTMLImageElement | HTMLVideoElement, signal: AbortSignal) {
  const video = element instanceof HTMLVideoElement;
  const width = video ? element.videoWidth : element.naturalWidth;
  const height = video ? element.videoHeight : element.naturalHeight;
  if (!width || !height) throw new Error('无法读取画面尺寸');
  const scale = Math.min(1, (video ? 960 : 1536) / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('浏览器无法处理画面');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(element, 0, 0, canvas.width, canvas.height);
  const max = video ? Math.floor(maxExtractionBytes / maxFrames) : maxFrameBytes;
  for (const quality of [0.86, 0.68, 0.5]) {
    signal.throwIfAborted();
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob || blob.size > max) continue;
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('读取画面失败'));
      reader.readAsDataURL(blob);
    });
  }
  throw new Error('画面过大，请缩小素材后重试');
}

async function prepare({ kind, url }: ExtractionSource, signal: AbortSignal): Promise<ExtractionMedia> {
  if (kind === 'image') {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    try {
      const ready = waitFor(image, 'load', signal);
      image.src = url;
      await ready;
      return { kind, frames: [await snapshot(image, signal)] };
    } finally {
      image.removeAttribute('src');
    }
  }

  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = video.defaultMuted = video.playsInline = true;
  video.preload = 'metadata';
  try {
    const metadata = waitFor(video, 'loadedmetadata', signal);
    video.src = url;
    await metadata;
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0 || duration > 86400) throw new Error('无法识别视频时长');
    const count = Math.min(maxFrames, Math.max(2, Math.ceil(duration)));
    const frames: string[] = [];
    // Seek sequentially without playback. Avoid the black frame at the exact end of some clips.
    for (let i = 0; i < count; i++) {
      const ready = waitFor(video, 'seeked', signal);
      video.currentTime = duration * (0.03 + 0.94 * i / (count - 1));
      await ready;
      frames.push(await snapshot(video, signal));
    }
    return { kind, frames, seconds: Math.max(0.01, Math.round(duration * 100) / 100) };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

export async function prepareExtraction(source: ExtractionSource | File, signal: AbortSignal) {
  if (!(source instanceof File)) return prepare(source, signal);
  if (!source.size || source.size > MAX_VIDEO_INPUT_BYTES) throw new Error('请选择不超过 100 MB 的文件');
  const kind = source.type.startsWith('video/') ? 'video' : 'image';
  if (kind === 'image' && !/^image\/(jpeg|webp|png)$/i.test(source.type)) throw new Error('请选择 JPG、PNG、WebP 或视频');
  const url = URL.createObjectURL(source);
  try {
    return await prepare({ kind, url }, signal);
  } finally {
    URL.revokeObjectURL(url);
  }
}
