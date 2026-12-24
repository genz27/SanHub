// Limits for inline uploads. Provider file IDs are not interchangeable with local media.
export const MAX_VIDEO_INPUT_BYTES = 32 * 1024 * 1024;

export function videoReferenceLimits(provider: string, model = '', duration = '8s') {
  const seconds = parseInt(duration, 10);
  const limit = {
    images: 1, videos: 0, minSeconds: 0, maxSeconds: 0, maxTotalSeconds: 0,
    maxBytes: MAX_VIDEO_INPUT_BYTES, mov: false, edit: false, fps: 0,
  };
  if (provider === 'meta' && /^muse-video-2(?:\.|-|$)/.test(model)) {
    return { ...limit, images: 20, videos: 5, minSeconds: 4, maxSeconds: 30, maxTotalSeconds: 30, mov: true, fps: 24 };
  }
  if ((provider === 'gemini' || provider === 'vertex') && /^gemini-omni-1\.2-flash(?:-|$)/.test(model)) {
    return { ...limit, images: 6, videos: seconds > 10 ? 1 : 3, maxSeconds: 3, maxTotalSeconds: 9,
      maxBytes: 14 * 1024 * 1024 };
  }
  if (provider === 'xai' && model === 'grok-imagine-video') {
    return { ...limit, images: seconds > 10 ? 1 : 7, videos: 1, maxSeconds: 8.7, maxTotalSeconds: 8.7, edit: true };
  }
  if (provider === 'xai' && model === 'grok-imagine-video-1.5') return { ...limit, images: 14 };
  if (provider === 'vertex' && model === 'veo-3.1-generate-001' && seconds === 8) return { ...limit, images: 3 };
  return limit;
}

export type VideoLimits = ReturnType<typeof videoReferenceLimits>;

export function referenceError(limits: VideoLimits, images: number, clips: number[], bytes: number) {
  if (clips.length > limits.videos || images > limits.images) return 'Too many references for this model or duration';
  if (clips.length && images && limits.edit) return 'Video editing cannot be combined with reference images';
  if (bytes > limits.maxBytes) return 'Reference files too large';
  if (clips.some(v => !Number.isFinite(v) || v <= 0 || v < limits.minSeconds || v > limits.maxSeconds)) {
    return 'Invalid reference video duration';
  }
  if (clips.reduce((sum, v) => sum + v, 0) > limits.maxTotalSeconds) return 'Total reference duration exceeded';
}

// Editing inherits the source length. Use the smallest configured tier that covers the clip.
export function editTier<T extends { value: string }>(durations: T[], seconds: number) {
  return durations.filter(d => parseInt(d.value, 10) >= seconds)
    .sort((a, b) => parseInt(a.value, 10) - parseInt(b.value, 10))[0];
}
