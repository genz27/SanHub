import type { ImageModel } from '@/types';

type ImageOptions = Pick<ImageModel, 'features' | 'imageSizes' | 'defaultImageSize' | 'aspectRatios' | 'resolutions'>;
type Flags = { tier_2k?: number; tier_4k?: number };
export type UpscaleTier = '2K' | '4K';

// An existing provider resolution selector always wins over the channel extension.
export function channelTiers(model: ImageOptions, flags: Flags) {
  const tiers: UpscaleTier[] = [];
  if (model.imageSizes?.some(size => size !== '1K')) return tiers;
  if (flags.tier_2k) tiers.push('2K');
  if (flags.tier_4k) tiers.push('4K');
  return tiers;
}

export function tierPixels(width: number, height: number, factor: number) {
  const scale = 1024 / Math.max(width, height);
  return [Math.round(width * scale) * factor, Math.round(height * scale) * factor];
}

export function withChannelTiers<T extends ImageOptions>(model: T, tiers: UpscaleTier[], display = false): T {
  if (!tiers.length) return model;
  const resolutions = { ...model.resolutions };
  // The provider must always receive its original resolution map.
  if (display) {
    for (const ratio of model.aspectRatios) {
      const [w, h] = ratio.split(':').map(Number);
      if (!w || !h) continue;
      const native = resolutions[ratio];
      const sizes: Record<string, string> = typeof native === 'string' ? { '1K': native } : { ...native };
      for (const tier of tiers) sizes[tier] = tierPixels(w, h, parseInt(tier, 10)).join('x');
      resolutions[ratio] = sizes;
    }
  }
  return {
    ...model, resolutions, imageSizes: ['1K', ...tiers], defaultImageSize: '1K',
    features: { ...model.features, imageSize: true },
  };
}
