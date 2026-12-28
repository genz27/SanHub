import type { ImageModel } from '@/types';
import {
  imageInputMaxBytes, imagePixelLimits, imageQualities, imageReferenceLimit, imageReferenceMaxBytes,
  usesApproximateImageSize, validImagePixels,
} from './image-capabilities';
import { aspectRatioOfSize, normalizeAspectRatio, normalizePixelSize } from './image-sizing';
import { resolveImageTarget } from './image-target';
import { imageBytes } from './native-api';
import type { ReferenceImage } from './media-input';

type Options = { size?: unknown; imageSize?: unknown; aspectRatio?: unknown; aspect_ratio?: unknown; quality?: unknown };

function option(value: unknown) {
  if (value == null || value === '') return;
  if (typeof value !== 'string' || value.length > 80 || !value.trim()) throw new Error('Invalid image parameter');
  return value.trim();
}

function checkPrompt(type: string, model: string, prompt: string, count: number) {
  if (type === 'modelscope' && prompt.length >= 2000 && Array.from(prompt).length >= 2000) {
    throw new Error('ModelScope requires fewer than 2000 prompt characters');
  }
  if (type !== 'meta' || model !== 'muse-image-2.0') return;
  // Each repeated tag counts again; unmentioned inputs each consume one slot.
  const mentioned = new Set<number>();
  let mentions = 0;
  const tags = /@Image(\d+)/g;
  let match;
  while ((match = tags.exec(prompt))) {
    const index = Number(match[1]);
    if (index < 1 || index > count) throw new Error('Unknown Muse reference image');
    mentioned.add(index);
    if (++mentions + count - mentioned.size > 10) throw new Error('Too many Muse reference image mentions');
  }
}

// Shared by the session and API-key entry points before admission or upstream work.
export function imageRequestOptions(type: string, model: ImageModel, body: Options, count: number, prompt: string) {
  const id = model.apiModel;
  const { features } = model;
  if (count > imageReferenceLimit(type, id, features.multipleImages) ||
      (count && !features.imageToImage) || (!count && (model.requiresReferenceImage || !features.textToImage))) {
    throw new Error('Unsupported reference image count');
  }
  checkPrompt(type, id, prompt, count);
  const quality = option(body.quality);
  if (quality && !imageQualities(type, id).includes(quality)) throw new Error('Unsupported image quality');
  const rawSize = option(body.size);
  const alias = usesApproximateImageSize(type, id);
  const rawRatio = option(body.aspect_ratio) ?? option(body.aspectRatio);
  const alternate = alias ? option(body.aspectRatio) : undefined;
  const rawTier = option(body.imageSize);
  if (alternate && normalizeAspectRatio(alternate) !== normalizeAspectRatio(rawRatio)) {
    throw new Error('Conflicting image aspect ratios');
  }
  const automatic = (rawSize === 'auto' && (!rawRatio || rawRatio === 'auto')) ||
    (rawRatio === 'auto' && !rawSize);
  if (automatic && validImagePixels(type, id, 'auto')) {
    if (rawTier && !model.imageSizes?.includes(rawTier)) throw new Error('Unsupported image size or aspect ratio');
    return { size: 'auto', quality, aspectRatio: undefined, imageSize: rawTier };
  }
  const size = rawSize === 'auto' && type !== 'xai' ? rawSize : normalizePixelSize(rawSize);
  const sizeRatio = !size ? normalizeAspectRatio(rawSize) : undefined;
  const ratio = normalizeAspectRatio(rawRatio);
  if ((rawRatio && !ratio) || (rawSize && !size && !sizeRatio) || (ratio && sizeRatio && sizeRatio !== ratio)) {
    throw new Error('Invalid image size or aspect ratio');
  }

  if (size) {
    if (rawTier || (ratio && (size === 'auto' || type === 'vertex' ||
        normalizeAspectRatio(aspectRatioOfSize(size)) !== ratio))) throw new Error('Conflicting image dimensions');
    const inferred = normalizeAspectRatio(aspectRatioOfSize(size));
    const allowedPreset = type !== 'vertex' && type !== 'gemini' && inferred &&
      normalizePixelSize(resolveImageTarget(id, model.resolutions, inferred).size) === size;
    if (!validImagePixels(type, id, size) && (imagePixelLimits(type, id) || !allowedPreset)) {
      throw new Error('Unsupported image dimensions');
    }
    return { size, quality, aspectRatio: inferred, imageSize: undefined };
  }

  const aspectRatio = ratio || sizeRatio || model.defaultAspectRatio;
  const imageSize = rawTier || model.defaultImageSize;
  if ((model.aspectRatios.length && !model.aspectRatios.includes(aspectRatio)) ||
      (imageSize && !model.imageSizes?.includes(imageSize))) throw new Error('Unsupported image size or aspect ratio');
  return { aspectRatio: type === 'xai' && count === 1 ? undefined : aspectRatio, imageSize, quality, size: undefined };
}

export function imageInputBytes(type: string, id: string, images: ReferenceImage[], videoBytes = 0) {
  let total = videoBytes;
  for (const image of images) {
    const bytes = Buffer.byteLength(imageBytes(image), 'base64');
    if (bytes > imageReferenceMaxBytes(type, id)) throw new Error('Reference image too large');
    total += bytes;
  }
  if (total > imageInputMaxBytes(type, id)) throw new Error('Reference files too large');
  return total;
}
