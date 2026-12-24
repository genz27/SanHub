import type { ImageGenerateRequest } from './image-generator-shared';
import { googleInteraction, imageBytes, type NativeApi } from './native-api';

export async function googleImage(api: NativeApi, model: string, request: ImageGenerateRequest) {
  const { prompt, images = [], videos = [], aspectRatio, imageSize, size } = request;
  if (api.type === 'gemini' && model.startsWith('gemini-nano-banana-')) {
    return googleInteraction(api, model, prompt, images, {
      type: 'image', aspect_ratio: aspectRatio, image_size: imageSize,
    }, videos);
  }
  const root = api.base + (api.type === 'vertex' ? '/publishers/google' : '');
  const data = await api.json(root + '/models/' + encodeURIComponent(model) + ':generateContent', {
    contents: [{
      role: 'user',
      parts: [
        { text: prompt },
        ...[...images, ...videos].map(input => ({ inlineData: { mimeType: input.mimeType, data: imageBytes(input) } })),
      ],
    }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: size ? { imageSize: size } : { aspectRatio, imageSize },
    },
  });
  for (const part of data.candidates?.[0]?.content?.parts ?? []) {
    if (!part.thought && part.inlineData?.data && part.inlineData.mimeType?.startsWith('image/')) {
      return 'data:' + part.inlineData.mimeType + ';base64,' + part.inlineData.data;
    }
  }
  throw new Error('Missing image in Google response');
}
