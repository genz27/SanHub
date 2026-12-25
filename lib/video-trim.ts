import type { VideoLimits } from './video-references';

export type VideoTrim = { startMs: number; durationMs: number };

// Browser metadata can include an AAC tail. The server checks the video track itself.
export const PREVIEW_TOLERANCE_MS = 80;

export function canTrimVideo(limits: VideoLimits) {
  return !!limits.minimax || (limits.fps === 24 && !!limits.sizes?.length);
}

export function clipSeconds(clip: { seconds: number; trim?: VideoTrim }) {
  return clip.trim ? clip.trim.durationMs / 1000 : clip.seconds;
}

type Preview = { seconds: number; trim?: VideoTrim };

export function clipDurationError(limits: VideoLimits, clips: Preview[]) {
  const adjustable = canTrimVideo(limits);
  let total = 0;
  for (const clip of clips) {
    if (!adjustable && clip.trim) return '当前模型不支持视频选段，请切回原模型或移除已选片段';
    const ms = clipSeconds(clip) * 1000;
    const margin = adjustable && !clip.trim ? PREVIEW_TOLERANCE_MS : 0;
    if (!Number.isFinite(ms) || ms <= 0) return '无法读取参考视频，请移除后重新选择';
    if (ms < limits.minSeconds * 1000 - margin) return '每段参考视频至少需要 ' + limits.minSeconds + ' 秒';
    if (ms > limits.maxSeconds * 1000 + margin) {
      return adjustable ? '请点击视频选段，每段最多 ' + limits.maxSeconds + ' 秒'
        : '每段参考视频最多 ' + limits.maxSeconds + ' 秒';
    }
    total += ms;
  }
  const tolerance = adjustable && clips.some(clip => !clip.trim) ? PREVIEW_TOLERANCE_MS : 0;
  if (total > limits.maxTotalSeconds * 1000 + tolerance) {
    return '参考视频合计最多 ' + limits.maxTotalSeconds + ' 秒' + (adjustable ? '，请点击视频调整选段' : '');
  }
}

// The same ordering applies to stored originals and multipart uploads on both sides.
export function encodeVideoTrims(clips: Preview[]) {
  return clips.some(clip => clip.trim) ? JSON.stringify(clips.map(clip => clip.trim ?? null)) : undefined;
}
