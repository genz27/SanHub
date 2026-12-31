import { H3_MAX_AUDIOS, H3_MAX_AUDIO_BYTES } from './minimax-limits';
import { readReferenceAudios } from './minimax-input';
import { MAX_REFERENCE_BYTES, validReference, type ReferenceImage } from './media-input';
import { parseDataUrl } from './v1-data-url';
import { referenceError, videoReferenceLimits, type VideoLimits } from './video-references';
import { meaiccProfile } from './meaicc-models';
import { validateVideoImages, VideoInputError } from './video-upload';
import { prepareVideoReferences } from './video-prepare';
import { canTrimVideo } from './video-trim';

function entries(value: unknown, field: string, max: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length || value.length > max) throw new Error('Invalid ' + field + ' reference count');
  return value.map(item => {
    if (!item || typeof item !== 'object' || Object.keys(item).length !== 1 || typeof item[field] !== 'string') {
      throw new Error('Expected a single inline ' + field);
    }
    return item[field];
  });
}

export async function serviceVideoReferences(
  body: Record<string, unknown>, provider: string, model: string, duration: string, signal?: AbortSignal
) {
  const limits: VideoLimits = videoReferenceLimits(provider, model, duration);
  const images = entries(body.reference_images, 'image_url', limits.images);
  const videos = entries(body.reference_videos, 'video_url', limits.videos);
  const profile = provider === 'meaicc' ? meaiccProfile(model) : undefined;
  const audios = entries(body.reference_audios, 'audio_url', limits.minimax ? H3_MAX_AUDIOS : profile?.audios ?? 0);
  const files: ReferenceImage[] = [];
  if (body.input_reference !== undefined) {
    if (images.length || videos.length || audios.length) throw new Error('Cannot combine input_reference and reference arrays');
    const input = body.input_reference;
    const image = typeof input === 'string' ? parseDataUrl(input)
      : input instanceof Blob && input.size <= MAX_REFERENCE_BYTES
        ? { mimeType: input.type, data: Buffer.from(await input.arrayBuffer()).toString('base64') } : null;
    if (!validReference(image)) throw new Error('Invalid input_reference');
    files.push(image);
  }
  for (const url of images) {
    const image = parseDataUrl(url);
    if (!validReference(image)) throw new Error('Expected an inline base64 image_url');
    files.push(image);
  }
  validateVideoImages(provider, files);
  let bytes = files.reduce((total, file) => total + Buffer.byteLength(file.data, 'base64'), 0);
  const sources = [];
  for (const url of videos) {
    const head = /^data:(video\/(?:mp4|quicktime));base64,/.exec(url);
    if (!head) throw new Error('Expected an inline base64 video_url');
    const data = url.slice(head[0].length);
    const size = Buffer.byteLength(data, 'base64');
    bytes += size;
    if (bytes > limits.maxBytes || (!canTrimVideo(limits) && size > (limits.maxVideoBytes ?? limits.maxBytes))) {
      throw new Error('Video reference exceeds the upload limit');
    }
    if (!size || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('Invalid base64 video_url');
    sources.push({ type: head[1], size, buffer: Buffer.from(data, 'base64') });
  }
  const audioSources = audios.map(url => {
    const audio = parseDataUrl(url);
    if (!audio || !/^audio\/(?:mpeg|mp3|x-mp3|wav|x-wav|wave|vnd\.wave)$/.test(audio.mimeType)) {
      throw new Error('Expected an inline base64 audio_url');
    }
    const size = Buffer.byteLength(audio.data, 'base64');
    bytes += size;
    if (bytes > limits.maxBytes || (limits.minimax && size > H3_MAX_AUDIO_BYTES) || audio.data.length % 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(audio.data)) throw new Error('Invalid base64 audio_url or size');
    return { type: audio.mimeType, size, buffer: Buffer.from(audio.data, 'base64') };
  });
  const prepared = await prepareVideoReferences(sources, limits, bytes, [], signal).catch(error => {
    if (error instanceof VideoInputError) throw error;
    throw new Error('Invalid video_url media');
  });
  const { clips } = prepared;
  const referenceAudios = await readReferenceAudios(audioSources, provider, model, clips.reduce((sum, clip) => sum + clip.seconds, 0));
  const problem = referenceError(limits, files.length, clips.map(clip => clip.seconds), prepared.bytes);
  if (problem) throw new Error(problem);
  return { files, referenceVideos: clips.map(clip => clip.file), referenceAudios };
}
