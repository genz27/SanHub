import { uploadImageForApi, type ImageGenerateRequest } from './image-generator-shared';
import { imageUrl, waitForMedia, type NativeApi } from './native-api';

export async function generateWithModelScope(
  api: NativeApi, model: string, request: ImageGenerateRequest, size?: string
): Promise<string> {
  const references = await Promise.all((request.images ?? []).map((image, i) => uploadImageForApi(imageUrl(image), i)));
  const task = await api.json(api.base + '/images/generations', {
    model, prompt: request.prompt, size, image_url: references.length ? references : undefined,
  });
  if (!task.task_id) {
    const url = task.images?.[0]?.url;
    if (typeof url === 'string' && /^https?:\/\//.test(url)) return url;
    throw new Error('Missing ModelScope task ID');
  }
  const endpoint = api.base + '/tasks/' + encodeURIComponent(task.task_id);
  return waitForMedia(async () => {
    const job = await api.json(endpoint);
    if (['PENDING', 'RUNNING'].includes(job.task_status)) return;
    const url = job.output_images?.[0];
    if (job.task_status !== 'SUCCEED' || typeof url !== 'string' || !/^https?:\/\//.test(url)) {
      throw new Error('ModelScope image generation failed');
    }
    return url;
  });
}
