import type { ImageModel } from '@/types';
import { normalizePixelSize } from './image-sizing';
import type { ResolutionMap } from './image-target';
import { MAX_REFERENCE_BYTES } from './media-input';
import { MAX_VIDEO_INPUT_BYTES, type VideoLimits } from './video-references';

const googleRatios = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '4:5', '5:4', '21:9'];
const googleWide = [...googleRatios, '1:4', '4:1', '1:8', '8:1'];
const googleVideo = /^gemini-(?:nano-banana-(?:3|2\.1)|3\.1-flash-(?:lite-)?image)(?:-preview)?$/;
const googleOlder = /^gemini-(?:2\.5-flash|3-pro)-image(?:-preview)?$/;
const grok = /^grok-imagine-image(?:-2\.0)?$/;
const gptLatest = /^gpt-image-2\.(?:6-(?:sunburst|flare)|5-(?:sunburst|flare)(?:-2026-09-08)?)$/;
const gptSecond = /^gpt-image-2(?:-2026-04-21)?$/;
const oldOpenAI = /^(?:dall-e-[23]|chatgpt-image-latest|gpt-image-1(?:-mini|\.5(?:-2025-12-16)?)?)$/;
const google = (type: string) => type === 'gemini' || type === 'vertex';
const standardPixels = { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' };
// UI shortcuts for APIs accepting arbitrary pixel sizes, not provider enums.
const pixelPresets = {
  ...standardPixels, '16:9': '1536x864', '9:16': '864x1536', '4:3': '1280x960', '3:4': '960x1280',
  '4:5': '1024x1280', '5:4': '1280x1024', '21:9': '1792x768', '2:1': '1536x768', '1:2': '768x1536',
  '3:1': '1536x512', '1:3': '512x1536',
};

// The tiers are pixel-area targets. In particular, an 8K 16:9 frame is 10880x6120.
// Tables: https://aistudio.google.com/docs/image-generation#aspect-ratios-and-image-size
const banana3: Record<string, string[]> = {
  '1:1': ['1024x1024', '2048x2048', '4096x4096', '8192x8192'],
  '16:9': ['1344x756', '2720x1530', '5440x3060', '10880x6120'],
  '4:3': ['1152x864', '2336x1752', '4672x3504', '9344x7008'],
  '3:2': ['1248x832', '2496x1664', '4992x3328', '9984x6656'],
  '5:4': ['1120x895', '2272x1817', '4544x3634', '9088x7268'],
  '21:9': ['1493x640', '3061x1312', '6122x2624', '12244x5248'],
  '4:1': ['2048x512', '4096x1024', '8192x2048', '16384x4096'],
  '8:1': ['2816x352', '5632x704', '11264x1408', '22528x2816'],
};
const banana2: Record<string, string[]> = {
  '1:1': ['1024x1024', '2048x2048', '4096x4096', '512x512'],
  '16:9': ['1376x768', '2752x1536', '5504x3072', '688x384'],
  '4:3': ['1200x896', '2400x1792', '4800x3584', '600x448'],
  '3:2': ['1264x848', '2528x1696', '5056x3392', '632x424'],
  '5:4': ['1152x928', '2304x1856', '4608x3712', '576x464'],
  // The published 512 entry conflicts with 21:9. Request the tier and omit that pixel preview.
  '21:9': ['1584x672', '3168x1344', '6336x2688'],
  '4:1': ['2048x512', '4096x1024', '8192x2048', '1024x256'],
  '8:1': ['3072x384', '6144x768', '12288x1536', '1536x192'],
};
const flash25Pixels = {
  '1:1': '1024x1024', '16:9': '1344x768', '9:16': '768x1344', '4:3': '1184x864', '3:4': '864x1184',
  '3:2': '1248x832', '2:3': '832x1248', '4:5': '896x1152', '5:4': '1152x896', '21:9': '1536x672',
};

function googlePixels(model: string, ratios: string[], sizes: string[]): ResolutionMap {
  if (model.includes('flash-lite')) return {};
  if (model.startsWith('gemini-2.5-flash-image')) return flash25Pixels;
  const table = model.startsWith('gemini-nano-banana-3') ? banana3 : banana2;
  const tiers = ['1K', '2K', '4K', table === banana3 ? '8K' : '512'];
  const result: ResolutionMap = {};
  for (const ratio of ratios) {
    if (model.startsWith('gemini-3-pro-image') && !googleRatios.includes(ratio)) continue;
    const landscape = table[ratio];
    const row = landscape || table[ratio.split(':').reverse().join(':')];
    result[ratio] = Object.fromEntries(sizes.filter(tier => row[tiers.indexOf(tier)]).map(tier => {
      const pair = row[tiers.indexOf(tier)];
      return [tier, landscape ? pair : pair.split('x').reverse().join('x')];
    }));
  }
  return result;
}

type PixelLimits = { minPixels: number; maxPixels: number; maxRatio: number; multiple: number; maxEdge?: number };

export function checkImageProvider(type: string, model: string, base: string) {
  const host = new URL(base).hostname;
  if ((model.startsWith('muse-image-') && type !== 'meta') ||
      (model.startsWith('grok-imagine-image') && type !== 'xai') ||
      ((googleVideo.test(model) || googleOlder.test(model)) && !google(type)) ||
      (model.startsWith('gpt-image-') && type !== 'openai-compatible')) {
    throw new Error('Image model does not match the channel protocol');
  }
  if (host === 'api.openai.com' && oldOpenAI.test(model)) throw new Error('Retired OpenAI image model');
  if (host === 'generativelanguage.googleapis.com' &&
      /^(?:gemini-(?:3\.1-flash|3-pro|2\.5-flash)-image-preview|gemini-2\.0-flash-preview-image-generation|imagen-[34]\.)/.test(model)) {
    throw new Error('Retired Gemini image model');
  }
  if (type === 'vertex' && /(?:^|-)aiplatform\.googleapis\.com$/.test(host)) {
    const location = base.split('/').pop();
    if (['gemini-nano-banana-2.1', 'gemini-3.1-flash-lite-image', 'gemini-3-pro-image'].includes(model) &&
        location !== 'global') throw new Error('Image model requires locations/global');
    if (model === 'gemini-3.1-flash-image' && !['global', 'us', 'eu'].includes(location || '')) {
      throw new Error('Gemini 3.1 Flash Image requires locations/global, us or eu');
    }
  }
}

// The gateway accepts more ratios but silently changes them. These five requests
// preserved the aspect ratio within one pixel of rounding in the returned files.
const gpt26AliasPixels = {
  '1:1': pixelPresets['1:1'], '4:3': pixelPresets['4:3'], '3:4': pixelPresets['3:4'],
  '16:9': pixelPresets['16:9'], '9:16': pixelPresets['9:16'],
};

export function usesApproximateImageSize(type: string, model: string) {
  return type === 'openai-compatible' && model === 'gpt-image-2.6';
}

export function imagePixelLimits(type: string, model: string): PixelLimits | undefined {
  if (type === 'openai-compatible' && (gptLatest.test(model) || gptSecond.test(model))) {
    return { minPixels: 655360, maxPixels: 8294400, maxRatio: 3, multiple: 16, maxEdge: 3840 };
  }
  if (type === 'meta' && model === 'muse-image-2.0') {
    return { minPixels: 262144, maxPixels: 4608000, maxRatio: 4, multiple: 1 };
  }
  if (type === 'vertex' && model === 'gemini-nano-banana-3') {
    return { minPixels: 262144, maxPixels: 4194304, maxRatio: 8, multiple: 1 };
  }
}

export function validImagePixels(type: string, model: string, size: string) {
  if (size === 'auto') return (type === 'meta' && /^muse-image-[12]\.0$/.test(model)) ||
    (type === 'openai-compatible' && model.startsWith('gpt-image-'));
  const normalized = normalizePixelSize(size);
  const limits = imagePixelLimits(type, model);
  if (!normalized || !limits) return false;
  const [width, height] = normalized.split('x').map(Number);
  const edge = Math.max(width, height);
  if ((limits.maxEdge && edge > limits.maxEdge) || edge > Math.min(width, height) * limits.maxRatio ||
      width % limits.multiple || height % limits.multiple) return false;
  // Muse counts 16-pixel tiles for admission but renders the original unrounded dimensions.
  const area = type === 'meta' ? Math.ceil(width / 16) * Math.ceil(height / 16) * 256 : width * height;
  return area >= limits.minPixels && area <= limits.maxPixels;
}

export function imageQualities(type: string, model: string) {
  if (type === 'openai-compatible' && model.startsWith('gpt-image-')) {
    return ['auto', 'low', 'medium', 'high', ...(gptLatest.test(model) ? ['xhigh', 'max'] : [])];
  }
  if (type === 'xai' && model === 'grok-imagine-image-2.0') return ['auto', 'low', 'medium'];
  return [];
}

export function imageReferenceLimit(type: string, model: string, multiple = false) {
  if (!multiple) return 1;
  if (type === 'openai-compatible' && model.startsWith('gpt-image-')) return 16;
  if (google(type)) return model.startsWith('gemini-2.5-flash-image') ? 3 : 14;
  if (type === 'xai') return 5;
  return 10;
}

export function imageReferenceMaxBytes(type: string, model: string) {
  return type === 'vertex' && model.startsWith('gemini-2.5-flash-image') ? 7 * 1024 * 1024 : MAX_REFERENCE_BYTES;
}

// Local inline-upload budgets. Leave space for base64, prompt and metadata.
export function imageInputMaxBytes(type: string, model: string) {
  return type === 'gemini' && googleVideo.test(model) ? 14 * 1024 * 1024 : MAX_VIDEO_INPUT_BYTES;
}

export function imageVideoLimits(type: string, model: string): VideoLimits | undefined {
  if (!google(type) || !googleVideo.test(model)) return;
  // Approximate video-only context budgets, shared across all clips.
  const seconds = model.includes('flash-lite') ? 12 * 60 : 25 * 60;
  return {
    images: 14, videos: 10, minSeconds: 0, maxSeconds: seconds, maxTotalSeconds: seconds,
    maxBytes: imageInputMaxBytes(type, model), mov: true, fps: 0, edit: false,
  };
}

function imageOptions(type: string, model: string) {
  let imageSizes: string[] = [];
  let resolutions: ResolutionMap = {};
  let aspectRatios: string[];
  if (google(type) && (googleVideo.test(model) || googleOlder.test(model))) {
    const flash25 = model.startsWith('gemini-2.5-flash-image');
    const pro = model.startsWith('gemini-3-pro-image');
    aspectRatios = flash25 || (pro && type === 'gemini') ? googleRatios : googleWide;
    if (!flash25) {
      imageSizes = model.includes('flash-lite') ? ['1K'] : ['1K', '2K', '4K'];
      if (model.startsWith('gemini-nano-banana-3')) imageSizes.push('8K');
      if (model.startsWith('gemini-3.1-flash-image')) imageSizes.unshift('512');
    }
    resolutions = googlePixels(model, aspectRatios, imageSizes);
  } else if (type === 'xai' && grok.test(model)) {
    aspectRatios = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '2:1', '1:2',
      '19.5:9', '9:19.5', '20:9', '9:20', '21:9', '5:2', 'auto'];
    imageSizes = ['1K', '2K'];
  } else if (type === 'modelscope' && /(?:^|\/)(?:Qwen-Image|Z-Image-Turbo|FLUX\.|stable-diffusion)/i.test(model)) {
    resolutions = /(?:^|\/)FLUX\./i.test(model) ? {
      '1:1': '1024x1024', '16:9': '1024x576', '9:16': '576x1024', '4:3': '1024x768', '3:4': '768x1024',
      '3:2': '960x640', '2:3': '640x960', '4:5': '768x960', '5:4': '960x768',
    } : {
      ...standardPixels, '16:9': '1280x720', '9:16': '720x1280', '4:3': '1152x864', '3:4': '864x1152',
      '4:5': '1024x1280', '5:4': '1280x1024', '2:1': '1536x768', '1:2': '768x1536',
    };
    aspectRatios = Object.keys(resolutions);
  } else if (type === 'meta' && model === 'muse-image-2.0') {
    resolutions = { ...pixelPresets, '4:1': '2048x512', '1:4': '512x2048' };
    aspectRatios = Object.keys(resolutions);
  } else if (type === 'openai-compatible' && model.startsWith('gpt-image-')) {
    resolutions = usesApproximateImageSize(type, model) ? gpt26AliasPixels
      : imagePixelLimits(type, model) ? pixelPresets : standardPixels;
    aspectRatios = Object.keys(resolutions);
  } else {
    return;
  }
  return { aspectRatios, resolutions, imageSizes };
}

type CatalogOptions = Pick<ImageModel, 'features' | 'aspectRatios' | 'resolutions' | 'imageSizes' |
  'defaultImageSize' | 'defaultAspectRatio'>;

// Resolve legacy catalog defaults on both read paths without rewriting stored prices or credentials.
export function withImageCapabilities<T extends CatalogOptions>(type: string, model: string, entry: T): T {
  const options = imageOptions(type, model);
  if (!options) return entry;
  const { imageSizes, aspectRatios } = options;
  const { defaultImageSize, defaultAspectRatio } = entry;
  return {
    ...entry, ...options,
    defaultAspectRatio: aspectRatios.includes(defaultAspectRatio) ? defaultAspectRatio : '1:1',
    defaultImageSize: defaultImageSize && imageSizes.includes(defaultImageSize)
      ? defaultImageSize : imageSizes.length ? '1K' : undefined,
    features: {
      ...entry.features, imageSize: imageSizes.length > 0,
      multipleImages: entry.features.imageToImage && (entry.features.multipleImages || type === 'xai'),
      qualityOptions: imageQualities(type, model),
    },
  };
}
