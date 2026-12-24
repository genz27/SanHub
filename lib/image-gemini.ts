import type { ImageGenerateRequest } from './image-generator-shared';
import { googleInteraction, imageBytes, type NativeApi } from './native-api';

export async function googleImage(api: NativeApi, model: string, request: ImageGenerateRequest) {
  const { prompt, images = [], aspectRatio, imageSize } = request;
  if (api.type === 'gemini' && model.startsWith('gemini-nano-banana-')) {
    return googleInteraction(api, model, prompt, images, {
      type: 'image', aspect_ratio: aspectRatio, image_size: imageSize,
    });
  }
  const root = api.base + (api.type === 'vertex' ? '/publishers/google' : '');
  const data = await api.json(root + '/models/' + encodeURIComponent(model) + ':generateContent', {
    contents: [{
      role: 'user',
      parts: [
        { text: prompt },
        ...images.map(image => ({ inlineData: { mimeType: image.mimeType, data: imageBytes(image) } })),
      ],
    }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio, imageSize },
    },
  });
  for (const part of data.candidates?.[0]?.content?.parts ?? []) {
    if (!part.thought && part.inlineData?.data && part.inlineData.mimeType?.startsWith('image/')) {
      return 'data:' + part.inlineData.mimeType + ';base64,' + part.inlineData.data;
    }
  }
  throw new Error('Missing image in Google response');
}
