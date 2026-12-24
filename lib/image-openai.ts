import type { ImageGenerateRequest } from './image-generator-shared';
import { appendImage, imageUrl, type NativeApi } from './native-api';

export async function nativeImage(
  api: NativeApi, model: string, request: ImageGenerateRequest, size?: string
): Promise<string> {
  const { prompt, images = [], aspectRatio, quality } = request;
  const edit = images.length > 0;
  const url = api.base + (edit ? '/images/edits' : '/images/generations');
  let body: object;
  switch (api.type) {
    case 'openai-compatible': {
      if (edit) {
        const form = new FormData();
        form.append('prompt', prompt);
        form.append('model', model);
        if (size) form.append('size', size);
        if (quality) form.append('quality', quality);
        for (const image of images) appendImage(form, images.length > 1 ? 'image[]' : 'image', image);
        body = form;
      } else {
        body = { model, prompt, size, quality, n: 1 };
      }
      break;
    }
    case 'meta':
      body = {
        model, prompt, size, n: 1,
        images: edit ? images.map(image => ({ image_url: imageUrl(image) })) : undefined,
      };
      break;
    case 'xai':
      if (images.length > 1) throw new Error('Only one reference image is supported');
      body = {
        model, prompt, aspect_ratio: aspectRatio, response_format: 'b64_json',
        image: edit ? { type: 'image_url', url: imageUrl(images[0]) } : undefined,
      };
      break;
    case 'gitee':
      if (edit) throw new Error('Reference images are not enabled for this provider');
      body = { model, prompt, size };
      break;
    default:
      throw new Error('Unsupported image provider');
  }
  const data = await api.json(url, body);
  const item = data.data?.[0];
  if (item?.b64_json) {
    const mime = data.output_format === 'jpeg' || api.type === 'xai' ? 'image/jpeg' : 'image/png';
    return 'data:' + mime + ';base64,' + item.b64_json;
  }
  if (typeof item?.url === 'string' && /^https?:\/\//i.test(item.url)) return item.url;
  throw new Error('Missing image in provider response');
}
