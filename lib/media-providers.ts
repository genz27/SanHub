import { videoReferenceLimits } from './video-references';
import type { ChannelType, VideoChannelType } from '@/types';

export type MediaKind = 'image' | 'video';
type Provider = {
  label: string;
  baseUrl: string;
  image?: string[];
  video?: string[];
};

const banana = [
  'gemini-nano-banana-3', 'gemini-nano-banana-2.1', 'gemini-3.1-flash-lite-image',
  'gemini-3.1-flash-image', 'gemini-3-pro-image', 'gemini-2.5-flash-image',
];

// Examples are separate from the list returned by the account's API.
export const providers: Record<string, Provider> = {
  meta: {
    label: 'Meta Muse', baseUrl: 'https://api.meta.ai/v1',
    image: ['muse-image-2.0', 'muse-image-1.0'], video: ['muse-video-2.0'],
  },
  'openai-compatible': {
    label: 'OpenAI Images', baseUrl: 'https://api.openai.com/v1',
    image: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.5-flare'],
  },
  gemini: {
    label: 'Google Gemini API', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    image: banana, video: ['gemini-omni-1.2-flash'],
  },
  vertex: {
    label: 'Google Cloud', baseUrl: 'https://aiplatform.googleapis.com/v1/projects/PROJECT_ID/locations/global',
    image: banana,
    video: ['gemini-omni-1.2-flash', 'veo-3.1-generate-001', 'veo-3.1-fast-generate-001', 'veo-3.1-lite-generate-001'],
  },
  xai: {
    label: 'xAI Grok', baseUrl: 'https://api.grok.com/v1',
    image: ['grok-imagine-image-2.0', 'grok-imagine-image'],
    video: ['grok-imagine-video-1.5', 'grok-imagine-video-1.5-lite', 'grok-imagine-video'],
  },
  modelscope: { label: 'ModelScope', baseUrl: 'https://api-inference.modelscope.cn/v1', image: [] },
  gitee: { label: 'Gitee AI', baseUrl: 'https://ai.gitee.com/v1', image: [] },
  'openai-video': { label: 'OpenAI Videos (custom API)', baseUrl: '', video: [] },
};

export function supportsProvider(type: string, kind: MediaKind): type is ChannelType | VideoChannelType {
  return Object.prototype.hasOwnProperty.call(providers, type) && !!providers[type][kind];
}

export function apiBase(type: string, value: string): string {
  if (typeof value !== 'string' || value.length > 500 || /[\r\n]/.test(value)) throw new Error('Invalid API Base URL');
  const address = value.trim() || providers[type]?.baseUrl;
  if (!address || address.includes('PROJECT_ID')) throw new Error('Please configure the API Base URL');
  const url = new URL(address);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid API Base URL');
  }
  const base = url.href.replace(/\/+$/, '');
  if (type === 'vertex') {
    if (!/\/v1(?:beta1)?\/projects\/[^/]+\/locations\/[^/]+$/.test(base)) {
      throw new Error('Google Cloud Base URL must end in /v1/projects/PROJECT/locations/LOCATION');
    }
    return base;
  }
  if (type === 'openai-video' && url.hostname === 'api.openai.com') {
    throw new Error('OpenAI Videos API was retired on 2026-09-24');
  }
  const version = type === 'gemini' ? 'v1beta' : 'v1';
  return /\/v1(?:beta)?$/.test(base) ? base : base + '/' + version;
}

export function modelKind(id: string): MediaKind | 'other' | undefined {
  if (/^(?:muse-video|grok-imagine-video|gemini-omni|veo-|sora-)|-video(?:-|$)/i.test(id)) return 'video';
  if (/image|nano-banana|^dall-e|(?:^|\/)flux|kolors|stable-diffusion/i.test(id)) return 'image';
  if (/^(?:muse-spark|muse-lm|gpt-|o[134](?:-|$)|chatgpt|text-|whisper|tts-|omni-moderation|gemini-|grok-|claude-)|embedding|transcrib|realtime|audio/i.test(id)) return 'other';
}

export function modelBase(type: string, kind: MediaKind, baseUrl: string, model: string) {
  if (typeof model !== 'string') throw new Error('Invalid model ID');
  const detected = modelKind(model);
  if (!supportsProvider(type, kind) || !model || model.length > 200 || model.trim() !== model ||
      (detected && detected !== kind) || /[\s?#\\]/.test(model) || model === '.' || model === '..') {
    throw new Error('Unsupported media model');
  }
  const base = apiBase(type, baseUrl);
  if (type === 'vertex' && model === 'gemini-nano-banana-3' && !base.endsWith('/locations/global')) {
    throw new Error('Nano Banana 3 requires locations/global');
  }
  if (type === 'gemini' && model.startsWith('veo-')) {
    throw new Error('Configure a Google Cloud Veo channel');
  }
  return base;
}

export function imageDefaults(type: string, apiModel: string) {
  const google = type === 'gemini' || type === 'vertex';
  const edits = type === 'meta' || type === 'xai' || google ||
    (type === 'openai-compatible' && !apiModel.startsWith('dall-e-3')) ||
    (type === 'modelscope' && /edit/i.test(apiModel));
  const imageSizes = google && !apiModel.includes('2.5-flash')
    ? ['1K', '2K', '4K', ...(apiModel === 'gemini-nano-banana-3' ? ['8K'] : [])] : [];
  const wide = google || type === 'xai';
  return {
    features: {
      textToImage: true, imageToImage: edits, multipleImages: google || type === 'meta' || (edits && type === 'openai-compatible' && apiModel.startsWith('gpt-image-')),
      imageSize: imageSizes.length > 0, matting: false, upscale: false,
    },
    aspectRatios: wide ? ['1:1', '16:9', '9:16', '4:3', '3:4'] : ['1:1', '3:2', '2:3'],
    resolutions: wide ? {} as Record<string, string> : { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' },
    imageSizes, defaultAspectRatio: '1:1', defaultImageSize: imageSizes[0],
    requiresReferenceImage: type === 'modelscope' && /edit/i.test(apiModel),
    allowEmptyPrompt: false, costPerGeneration: 10,
  };
}

export function videoDefaults(type: string, apiModel: string) {
  const seconds = type === 'meta' ? [4, 8, 10, 15, 20, 30]
    : type === 'openai-video' ? [4, 8, 12]
    : apiModel.startsWith('veo-') ? [4, 6, 8] : [4, 6, 8, 10, 12, 15];
  const ratios = type === 'meta' ? ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] : ['16:9', '9:16'];
  return {
    features: { textToVideo: true, imageToVideo: true, videoToVideo: videoReferenceLimits(type, apiModel).videos > 0, supportStyles: false },
    aspectRatios: ratios.map(value => ({ value, label: value })),
    durations: seconds.map(n => ({ value: n + 's', label: n + 's', cost: 100 })),
    defaultAspectRatio: ratios[0], defaultDuration: '8s',
  };
}
