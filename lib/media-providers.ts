import { H3_MODEL } from './minimax-limits';
import { videoOutputOptions, videoReferenceLimits } from './video-references';
import { MEAICC_MODEL, meaiccModels, meaiccProfile } from './meaicc-models';
import { checkImageProvider, withImageCapabilities } from './image-capabilities';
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
    image: [
      'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.5-flare',
      'gpt-image-2.5-sunburst-2026-09-08', 'gpt-image-2.5-flare-2026-09-08',
      'gpt-image-2', 'gpt-image-2-2026-04-21',
    ],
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
  gitee: { label: 'Moark (Gitee AI)', baseUrl: 'https://api.moark.com/v1', image: ['Kolors'] },
  minimax: { label: 'MiniMax H3 V2', baseUrl: 'https://h3.aigpu.cn/v2', video: [H3_MODEL] },
  meaicc: { label: 'Meaicc · 视频', baseUrl: 'https://api.meaicc.com/v1', video: meaiccModels },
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
  if (type === 'minimax') return base.replace(/\/v[12]$/, '') + '/v2';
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

// Additional catalog names can also be aliases on existing custom channels.
// The original dedicated ID retains its previous protocol restriction.
export function matchesMeaiccProtocol(type: string, id: string) {
  return type === 'meaicc' ? !!meaiccProfile(id) : id !== MEAICC_MODEL;
}

export function modelKind(id: string, type?: string): MediaKind | 'other' | undefined {
  if (id === MEAICC_MODEL || ((!type || type === 'meaicc') && meaiccProfile(id))) return 'video';
  if (id.toLowerCase() === H3_MODEL.toLowerCase()) return 'video';
  if (/^(?:muse-video|grok-imagine-video|gemini-omni|veo-|sora-)|-video(?:-|$)/i.test(id)) return 'video';
  if (/image|nano-banana|^dall-e|(?:^|\/)flux|kolors|stable-diffusion/i.test(id)) return 'image';
  if (/^(?:muse-spark|muse-lm|gpt-|o[134](?:-|$)|chatgpt|text-|whisper|tts-|omni-moderation|gemini-|grok-|claude-)|embedding|transcrib|realtime|audio/i.test(id)) return 'other';
}

export function modelBase(type: string, kind: MediaKind, baseUrl: string, model: string) {
  if (typeof model !== 'string') throw new Error('Invalid model ID');
  const detected = modelKind(model, type);
  if (!supportsProvider(type, kind) || !model || model.length > 200 || model.trim() !== model ||
      (detected && detected !== kind) || /[\s?#\\]/.test(model) || model === '.' || model === '..') {
    throw new Error('Unsupported media model');
  }
  const base = apiBase(type, baseUrl);
  if (kind === 'image') checkImageProvider(type, model, base);
  if (type === 'vertex' && model === 'gemini-nano-banana-3' && !base.endsWith('/locations/global')) {
    throw new Error('Nano Banana 3 requires locations/global');
  }
  if (type === 'gemini' && model.startsWith('veo-')) {
    throw new Error('Configure a Google Cloud Veo channel');
  }
  if (kind === 'video') {
    if (!matchesMeaiccProtocol(type, model) ||
        (type === 'minimax' && model !== H3_MODEL) ||
        (model.toLowerCase() === H3_MODEL.toLowerCase() && type !== 'minimax' && type !== 'openai-video') ||
        (model.startsWith('muse-video-') && type !== 'meta') ||
        (model.startsWith('grok-imagine-video') && type !== 'xai') ||
        (model.startsWith('gemini-omni-') && type !== 'gemini' && type !== 'vertex') ||
        (model.startsWith('veo-') && type !== 'vertex') ||
        (model.startsWith('sora-') && type !== 'openai-video')) {
      throw new Error('Video model does not match the channel protocol');
    }
    if (type === 'vertex' && /(?:^|-)aiplatform\.googleapis\.com$/.test(new URL(base).hostname)) {
      if (model.startsWith('veo-3.1-') && !base.endsWith('/locations/us-central1')) {
        throw new Error('Veo 3.1 requires locations/us-central1');
      }
      if (model.startsWith('gemini-omni-1.2-flash') && !base.endsWith('/locations/global')) {
        throw new Error('Gemini Omni 1.2 Flash requires locations/global');
      }
    }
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
  return withImageCapabilities(type, apiModel, {
    features: {
      textToImage: true, imageToImage: edits, multipleImages: google || type === 'meta' || (edits && type === 'openai-compatible' && apiModel.startsWith('gpt-image-')),
      imageSize: imageSizes.length > 0, matting: false, upscale: false,
    },
    aspectRatios: wide ? ['1:1', '16:9', '9:16', '4:3', '3:4'] : ['1:1', '3:2', '2:3'],
    resolutions: wide ? {} as Record<string, string> : { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' },
    imageSizes, defaultAspectRatio: '1:1', defaultImageSize: imageSizes[0],
    requiresReferenceImage: type === 'modelscope' && /edit/i.test(apiModel),
    allowEmptyPrompt: false, costPerGeneration: 10,
  });
}

export function videoDefaults(type: string, apiModel: string) {
  const { seconds, ratios, defaultDuration } = videoOutputOptions(type, apiModel);
  return {
    features: { textToVideo: true, imageToVideo: true, videoToVideo: videoReferenceLimits(type, apiModel).videos > 0, supportStyles: false },
    aspectRatios: ratios.map(value => ({ value, label: value })),
    durations: seconds.map(n => ({ value: n + 's', label: n + 's', cost: 100 })),
    defaultAspectRatio: ratios[0], defaultDuration,
  };
}
