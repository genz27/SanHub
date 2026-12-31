import { H3_MODEL, h3Ratios, h3Resolutions, type MinimaxFrameMode } from './minimax-limits';
import { meaiccProfile } from './meaicc-models';

// Limits for inline uploads. Provider file IDs are not interchangeable with local media.
export const MAX_VIDEO_INPUT_BYTES = 100_000_000;
export const MAX_AUDIO_UPLOADS = 3;
export const meaiccFrameModes = ['reference', 'first_frame', 'first_last'] as const;

export function formatUploadLimit(bytes: number) {
  return bytes % 1_000_000 === 0 ? (bytes / 1_000_000) + ' MB' : (bytes / 1048576) + ' MiB';
}

export const MUSE_VIDEO_SIZES: Record<string, string> = {
  '16:9': '1280x720', '9:16': '720x1280', '1:1': '720x720',
  '4:3': '960x720', '3:4': '720x960', '21:9': '1680x720',
};

const muse = (provider: string, model: string) => provider === 'meta' && /^muse-video-2(?:\.|-|$)/.test(model);
const omni = (provider: string, model: string) =>
  (provider === 'gemini' || provider === 'vertex') && /^gemini-omni-1\.2-flash(?:-|$)/.test(model);
const veo31 = (provider: string, model: string) =>
  provider === 'vertex' && /^veo-3\.1-(?:fast-|lite-)?generate-001$/.test(model);

function range(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

export function videoRatio(value: string) {
  return value === 'landscape' ? '16:9' : value === 'portrait' ? '9:16' : value === 'square' ? '1:1' : value;
}

// The model catalog and generation endpoints must agree about each combination.
export function videoOutputOptions(provider: string, model = '', duration = '8s', imageCount = 0, videoCount = 0, frameMode: MinimaxFrameMode = 'reference') {
  const base = {
    ratios: ['16:9', '9:16'], seconds: [4, 6, 8], defaultDuration: '8s', inheritRatio: false,
    resolutions: ['720p'], defaultResolution: '720p', known: true,
  };
  if (provider === 'minimax' && model === H3_MODEL) {
    const ratios = frameMode !== 'reference' ? ['adaptive']
      : imageCount || videoCount ? [...h3Ratios, 'adaptive'] : h3Ratios;
    return { ...base, ratios, seconds: range(4, 15), resolutions: h3Resolutions, defaultResolution: '768P' };
  }
  const profile = provider === 'meaicc' && meaiccProfile(model);
  if (profile) {
    const resolutions = Object.keys(profile.outputs).filter(key => parseInt(duration, 10) <= profile.outputs[key]);
    return { ...base, ratios: profile.ratios, seconds: profile.seconds, defaultDuration: '10s',
      resolutions, defaultResolution: resolutions[0] || '' };
  }
  if (muse(provider, model)) {
    return { ...base, ratios: Object.keys(MUSE_VIDEO_SIZES), seconds: range(4, 30), defaultDuration: '10s' };
  }
  if (omni(provider, model)) {
    return { ...base, seconds: range(3, videoCount > 1 ? 10 : 15), defaultDuration: '10s',
      resolutions: ['360p', '720p', '1080p', '4k'] };
  }
  if (veo31(provider, model)) {
    const standard = model === 'veo-3.1-generate-001';
    return { ...base, seconds: standard && imageCount > 1 ? [8] : base.seconds,
      resolutions: standard && parseInt(duration, 10) === 8 ? ['720p', '1080p', '4k'] : ['720p', '1080p'] };
  }
  if (provider === 'xai' && /^grok-imagine-video(?:-1\.5(?:-lite)?)?$/.test(model)) {
    const legacy = model === 'grok-imagine-video';
    const editing = legacy && videoCount > 0;
    const multiple = imageCount > 1;
    return {
      ...base, ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9', '5:2'],
      seconds: range(1, legacy && multiple ? 10 : 15), inheritRatio: editing || imageCount === 1,
      resolutions: editing ? [] : legacy || multiple ? ['480p', '720p'] : ['480p', '720p', '1080p'],
      defaultResolution: editing ? '' : '480p',
    };
  }
  if (provider === 'openai-video') return { ...base, seconds: [4, 8, 12] };
  // A custom ID can have a different capability set. Keep administrator-supplied values authoritative.
  return { ...base, known: false, seconds: [4, 6, 8, 10, 12, 15], resolutions: [], defaultResolution: '' };
}

export function videoReferenceLimits(provider: string, model = '', duration = '8s') {
  const seconds = parseInt(duration, 10);
  const limit = {
    images: 1, videos: 0, minSeconds: 0, maxSeconds: 0, maxTotalSeconds: 0,
    maxBytes: MAX_VIDEO_INPUT_BYTES, mov: false, edit: false, fps: 0, sizes: [] as string[],
  };
  const profile = provider === 'meaicc' && meaiccProfile(model);
  if (profile) {
    const max = profile.maxMotionSeconds ?? Infinity;
    return { ...limit, images: profile.images, videos: profile.videos, mov: true, maxSeconds: max, maxTotalSeconds: max };
  }
  if (provider === 'minimax' && model === H3_MODEL) {
    return { ...limit, minimax: true, images: 9, videos: 3, minSeconds: 2, maxSeconds: 15,
      maxTotalSeconds: 15, maxVideoBytes: 50 * 1024 * 1024, mov: true };
  }
  if (muse(provider, model)) {
    return { ...limit, images: 20, videos: 5, maxVideoBytes: 50 * 1024 * 1024, minSeconds: 4, maxSeconds: 30, maxTotalSeconds: 30,
      mov: true, fps: 24, sizes: Object.values(MUSE_VIDEO_SIZES) };
  }
  if (omni(provider, model)) {
    return { ...limit, images: 6, videos: seconds > 10 ? 1 : 3, maxSeconds: 3, maxTotalSeconds: 9,
      mov: true, maxBytes: 14 * 1024 * 1024 };
  }
  if (provider === 'xai' && model === 'grok-imagine-video') {
    return { ...limit, images: seconds > 10 ? 1 : 7, videos: 1, maxSeconds: 8.7, maxTotalSeconds: 8.7, edit: true };
  }
  if (provider === 'xai' && model === 'grok-imagine-video-1.5') return { ...limit, images: 14 };
  if (provider === 'vertex' && (model === 'veo-3.1-fast-generate-001' ||
      (model === 'veo-3.1-generate-001' && seconds === 8))) return { ...limit, images: 3 };
  return limit;
}

export type VideoLimits = Omit<ReturnType<typeof videoReferenceLimits>, 'sizes'> & { sizes?: string[]; maxVideoBytes?: number; minimax?: boolean };

export function videoSizeError(limits: VideoLimits, width: number, height: number) {
  if (limits.minimax && (Math.min(width, height) < 256 || Math.max(width, height) > 5760 ||
      width / height < 0.4 || width / height > 2.5)) {
    return 'H3 参考视频宽高须为 256–5760 像素，宽高比须为 0.4–2.5';
  }
  if (limits.sizes?.length && !limits.sizes.includes(width + 'x' + height)) {
    return '参考视频尺寸须为 ' + limits.sizes.join('、');
  }
}

export function videoPromptError(provider: string, model: string, prompt: string, images: number, videos: number) {
  if (provider === 'meaicc') {
    const max = meaiccProfile(model)?.maxPrompt;
    if (max && prompt.length > max && (prompt.length > 2 * max || Array.from(prompt).length > max)) {
      return '当前模型的提示词最多 ' + max + ' 个字符';
    }
    return;
  }
  if (provider === 'minimax' && model === H3_MODEL) {
    if (!prompt.trim()) return '请填写 H3 视频提示词';
    if (new TextEncoder().encode(prompt).length > 100_000) return 'H3 提示词不能超过 100,000 个 UTF-8 字节';
    return;
  }
  if (!muse(provider, model)) return;
  if (prompt.length > 64_000 || (prompt.length > 32_000 && Array.from(prompt).length > 32_000)) {
    return 'Meta 提示词最多 32,000 个字符';
  }
  const pattern = /@(Image|Video|Audio)(\d+)(?![A-Za-z0-9_])/gi;
  let tag: RegExpExecArray | null;
  while ((tag = pattern.exec(prompt))) {
    const kind = tag[1][0].toUpperCase() + tag[1].slice(1).toLowerCase();
    if (tag[1] !== kind || tag[2].startsWith('0')) {
      return '请按素材编号引用，区分大小写，例如 @Image1、@Video1';
    }
    const count = tag[1] === 'Image' ? images : tag[1] === 'Video' ? videos : 0;
    if (!Number(tag[2]) || Number(tag[2]) > count) return '提示词引用了未上传的素材 ' + tag[0].slice(0, 32);
  }
}

export function referenceError(limits: VideoLimits, images: number, clips: number[], bytes: number) {
  if (clips.length > limits.videos || images > limits.images) return 'Too many references for this model or duration';
  if (clips.length && images && limits.edit) return 'Video editing cannot be combined with reference images';
  if (bytes > limits.maxBytes) return 'Reference files too large';
  if (clips.some(v => !Number.isFinite(v) || v <= 0 || v < limits.minSeconds || v > limits.maxSeconds)) {
    return 'Invalid reference video duration';
  }
  if (clips.reduce((sum, v) => sum + v, 0) - limits.maxTotalSeconds > 1e-9) return 'Total reference duration exceeded';
}

// Editing inherits the source length. Use the smallest configured tier that covers the clip.
export function editTier<T extends { value: string }>(durations: T[], seconds: number) {
  return durations.filter(d => parseInt(d.value, 10) >= seconds)
    .sort((a, b) => parseInt(a.value, 10) - parseInt(b.value, 10))[0];
}
