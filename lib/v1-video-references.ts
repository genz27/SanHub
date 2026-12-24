import { MAX_REFERENCE_BYTES, validReference, type ReferenceImage } from './media-input';
import { parseDataUrl } from './v1-data-url';
import { referenceError, videoReferenceLimits, type VideoLimits } from './video-references';
import { readVideo, validateVideoImages, VideoInputError } from './video-upload';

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
  body: Record<string, unknown>, provider: string, model: string, duration: string
) {
  const limits: VideoLimits = videoReferenceLimits(provider, model, duration);
  const images = entries(body.reference_images, 'image_url', limits.images);
  const videos = entries(body.reference_videos, 'video_url', limits.videos);
  const files: ReferenceImage[] = [];
  if (body.input_reference !== undefined) {
    if (images.length || videos.length) throw new Error('Cannot combine input_reference and Meta reference arrays');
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
  const clips = [];
  for (const url of videos) {
    const head = /^data:(video\/(?:mp4|quicktime));base64,/.exec(url);
    if (!head) throw new Error('Expected an inline base64 video_url');
    const data = url.slice(head[0].length);
    const size = Buffer.byteLength(data, 'base64');
    bytes += size;
    if (bytes > limits.maxBytes || size > (limits.maxVideoBytes ?? limits.maxBytes)) {
      throw new Error('Video reference exceeds the upload limit');
    }
    if (!size || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('Invalid base64 video_url');
    try {
      clips.push(await readVideo({ type: head[1], size, buffer: Buffer.from(data, 'base64') }, limits));
    } catch (error) {
      if (error instanceof VideoInputError) throw error;
      throw new Error('Invalid video_url media');
    }
  }
  const problem = referenceError(limits, files.length, clips.map(clip => clip.seconds), bytes);
  if (problem) throw new Error(problem);
  return { files, referenceVideos: clips.map(clip => clip.file) };
}
