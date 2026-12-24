import type { VideoConfigObject, VideoDuration, VideoModelFeatures } from '@/types';
import { videoOutputOptions, videoRatio, videoReferenceLimits } from '../video-references';

export function parseVideoFeatures(raw: unknown): VideoModelFeatures {
  const defaults: VideoModelFeatures = {
    textToVideo: true,
    imageToVideo: false,
    videoToVideo: false,
    supportStyles: false,
  };
  if (!raw) return defaults;
  if (typeof raw === 'string') {
    try {
      return { ...defaults, ...JSON.parse(raw) };
    } catch {
      return defaults;
    }
  }
  if (typeof raw === 'object') {
    return { ...defaults, ...(raw as VideoModelFeatures) };
  }
  return defaults;
}

export function videoCatalogFeatures(row: { channel_type: string; api_model: string; features: unknown }) {
  return {
    ...parseVideoFeatures(row.features),
    videoToVideo: videoReferenceLimits(row.channel_type, row.api_model).videos > 0,
  };
}

function arrayItems(raw: unknown): unknown[] {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return Array.isArray(raw) ? raw : [];
}

export function parseVideoAspectRatios(raw: unknown): Array<{ value: string; label: string }> {
  return arrayItems(raw).flatMap(item => {
    const value = (item as { value?: unknown } | null)?.value;
    if (typeof value !== 'string' || !value) return [];
    const label = (item as { label?: unknown }).label;
    return [{ value, label: typeof label === 'string' && label ? label : videoRatio(value) }];
  });
}

export function parseVideoDurations(raw: unknown): VideoDuration[] {
  return arrayItems(raw).flatMap(item => {
    const { value, label, cost } = (item ?? {}) as Partial<VideoDuration>;
    if (typeof value !== 'string' || !/^[1-9]\d*s?$/.test(value) || !Number.isSafeInteger(parseInt(value, 10)) ||
        typeof cost !== 'number' || !Number.isSafeInteger(cost) || cost < 0) return [];
    return [{ value, label: typeof label === 'string' && label ? label : value, cost }];
  });
}

// Never invent prices for durations absent from an existing model's tariff.
export function videoCatalogOptions(row: {
  channel_type: string; api_model: string; aspect_ratios: unknown; durations: unknown;
  default_aspect_ratio?: string; default_duration?: string;
}) {
  const options = videoOutputOptions(row.channel_type, row.api_model);
  const aspectRatios = options.known
    ? options.ratios.map(value => ({ value, label: value }))
    : parseVideoAspectRatios(row.aspect_ratios);
  const durations = parseVideoDurations(row.durations)
    .filter(item => !options.known || options.seconds.includes(parseInt(item.value, 10)));
  const defaultAspectRatio = aspectRatios.find(item =>
    videoRatio(item.value) === videoRatio(row.default_aspect_ratio || '16:9'))?.value ?? aspectRatios[0]?.value ?? '';
  const defaultDuration = durations.find(item => item.value === row.default_duration)?.value ??
    durations.find(item => item.value === options.defaultDuration)?.value ?? durations[0]?.value ?? '';
  return { aspectRatios, durations, defaultAspectRatio, defaultDuration };
}

export function parseVideoConfigObject(raw: unknown): VideoConfigObject | undefined {
  if (!raw) return undefined;
  let parsed: unknown = raw;

  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  if (!parsed || typeof parsed !== 'object') return undefined;
  const candidate = parsed as Record<string, unknown>;
  const output: VideoConfigObject = {};

  if (typeof candidate.aspect_ratio === 'string' && candidate.aspect_ratio.trim()) {
    output.aspect_ratio = candidate.aspect_ratio.trim() as VideoConfigObject['aspect_ratio'];
  }
  if (typeof candidate.video_length === 'number' && Number.isFinite(candidate.video_length)) {
    output.video_length = Math.floor(candidate.video_length);
  }
  if (typeof candidate.resolution === 'string' && candidate.resolution.trim()) {
    output.resolution = candidate.resolution.trim().toUpperCase() as VideoConfigObject['resolution'];
  }
  if (typeof candidate.preset === 'string' && candidate.preset.trim()) {
    output.preset = candidate.preset.trim().toLowerCase() as VideoConfigObject['preset'];
  }

  return Object.keys(output).length > 0 ? output : undefined;
}
