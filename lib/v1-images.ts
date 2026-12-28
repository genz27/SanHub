import { generationFailure } from './provider-error';
import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { getImageModelWithChannel } from './db/image-catalog-runtime';
import { getGenerationMedia } from './db/generation-lookup-reads';
import { admitGeneration, validRequestId } from './db/generation-client-request';
import { updateGeneration } from './db/generation-mutations';
import { checkImageConfig, generateImage, upscaleIntent } from './image-generator';
import { imageInputBytes, imageRequestOptions } from './image-request';
import { boundedVideoBody, videoReferenceDigest } from './video-upload';
import { MAX_REFERENCE_BYTES, validReference, type ReferenceImage } from './media-input';
import { assertPromptsAllowed } from './prompt-blocklist';
import { buildErrorResponse, parseDataUrl } from './v1';
import { requireApiKey, SERVICE_OWNER, serviceModels } from './v1-media';

async function readReference(value: unknown, origin: string): Promise<ReferenceImage> {
  if (value instanceof Blob && value.size <= MAX_REFERENCE_BYTES) {
    return { mimeType: value.type, data: Buffer.from(await value.arrayBuffer()).toString('base64') };
  }
  const url = typeof value === 'string' ? value : (value as { image_url?: string })?.image_url;
  if (typeof url === 'string') {
    const parsed = parseDataUrl(url);
    if (parsed) return parsed;
    if (/^https?:\/\//i.test(url)) {
      const { fetchExternalBuffer } = await import('./safe-fetch');
      const { buffer, contentType } = await fetchExternalBuffer(url, {
        origin, allowRelative: false, maxBytes: MAX_REFERENCE_BYTES, timeoutMs: 10000,
      });
      return { mimeType: contentType.split(';')[0], data: buffer.toString('base64') };
    }
  }
  throw new Error('Invalid image input');
}

async function imageData(id: string, url: string, format: string | undefined, origin: string) {
  const external = /^https?:\/\//i.test(url);
  if (format === 'url' || (!format && external)) return { url: origin + '/api/v1/images/' + id + '/content' };
  const inline = parseDataUrl(url);
  if (inline) return { b64_json: inline.data };
  if (url.startsWith('file:')) {
    const { readMediaFile } = await import('./media-read');
    const file = await readMediaFile(url);
    if (file) return { b64_json: file.buffer.toString('base64') };
  } else if (external || url.startsWith('/cache/s3?')) {
    const { streamProtectedMedia } = await import('./protected-media');
    const { readResponseBuffer } = await import('./safe-fetch');
    // Only replay the authorized generation's object. Never forward client range or auth headers.
    const request = new Request(origin, { signal: AbortSignal.timeout(120000) });
    const response = await streamProtectedMedia(request, url, id, false, 'inline');
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error('Unavailable image output');
    }
    // An 8K Nano Banana 3 PNG can exceed 150 MiB.
    const buffer = await readResponseBuffer(response, 192 * 1024 * 1024);
    return { b64_json: buffer.toString('base64') };
  }
  throw new Error('Missing image output');
}

export async function submitImage(request: NextRequest, edit: boolean) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const clientRequestId = request.headers.get('Idempotency-Key') ?? undefined;
  if (!validRequestId(clientRequestId)) return buildErrorResponse('Invalid Idempotency-Key', 400);
  let body;
  let inputs: unknown[];
  try {
    const payload = boundedVideoBody(request);
    if (request.headers.get('content-type')?.includes('multipart/form-data')) {
      const form = await payload.formData();
      body = Object.fromEntries(form);
      inputs = [...form.getAll('image'), ...form.getAll('image[]')];
    } else {
      body = await payload.json();
      inputs = body.images ?? (Array.isArray(body.image) ? body.image : body.image ? [body.image] : []);
    }
  } catch {
    return buildErrorResponse('Invalid request body', 400);
  }
  if (typeof body?.prompt !== 'string' || !body.prompt.trim() || typeof body.model !== 'string') {
    return buildErrorResponse('Model and prompt are required', 400);
  }
  const prompt = body.prompt.trim();
  const format = body.response_format;
  if ((format && !['url', 'b64_json'].includes(format)) || (body.n != null && Number(body.n) !== 1)) {
    return buildErrorResponse('Only one image and url or b64_json are supported', 400);
  }
  const selected = (await serviceModels()).find(item => item.kind === 'image' &&
    (item.publicId === body.model || item.id === body.model));
  const config = selected && await getImageModelWithChannel(selected.id);
  if (!config) return buildErrorResponse('Unknown image model', 400);
  const { model } = config;
  if (!Array.isArray(inputs) || edit !== (inputs.length > 0)) {
    return buildErrorResponse('Unsupported image input', 400);
  }
  let options;
  try {
    options = imageRequestOptions(config.channel.type, model, {
      size: body.size, aspectRatio: body.aspectRatio, aspect_ratio: body.aspect_ratio,
      imageSize: body.image_size ?? body.imageSize, quality: body.quality,
    }, inputs.length, prompt);
  } catch (error) {
    return buildErrorResponse((error as Error).message, 400);
  }
  const origin = new URL(process.env.NEXTAUTH_URL || request.url).origin;
  const images: ReferenceImage[] = [];
  try {
    checkImageConfig(config);
    await assertPromptsAllowed([prompt]);
    let bytes = 0;
    for (let offset = 0; offset < inputs.length; offset += 3) {
      const batch = await Promise.all(inputs.slice(offset, offset + 3).map(value => readReference(value, origin)));
      if (!batch.every(validReference)) throw new Error('Invalid reference');
      bytes = imageInputBytes(config.channel.type, model.apiModel, batch, bytes);
      images.push(...batch);
    }
  } catch {
    return buildErrorResponse('Invalid prompt, image or model configuration', 400);
  }
  const params = {
    modelId: model.id, model: model.apiModel, clientRequestId, imageCount: images.length,
    referenceDigest: videoReferenceDigest(images), ...options, ...upscaleIntent(config, options.imageSize),
  };
  try {
    const { generation, created } = await admitGeneration({
      userId: SERVICE_OWNER, type: 'gemini-image', prompt, params, cost: 0, resultUrl: '', status: 'pending',
    }, false);
    const { id } = generation;
    let url;
    if (created) {
      try {
        if (!await updateGeneration(id, { status: 'processing' }, SERVICE_OWNER)) throw new Error('Task not available');
        const safetyIdentifier = createHash('sha256').update(SERVICE_OWNER).digest('hex');
        const result = await generateImage({ ...params, prompt, images, safetyIdentifier }, config);
        const { saveMediaAsync } = await import('./media-storage');
        const resultUrl = await saveMediaAsync(id, result.url, { publicBaseUrl: origin });
        if (!await updateGeneration(id, { status: 'completed', resultUrl }, SERVICE_OWNER)) {
          throw new Error('Image task is no longer active');
        }
        url = format === 'b64_json' && !result.url.startsWith('data:') ? resultUrl : result.url;
      } catch (error) {
        const errorMessage = generationFailure(id, 'image', error);
        await updateGeneration(id, { status: 'failed', errorMessage }, SERVICE_OWNER);
        return buildErrorResponse(errorMessage, 502, 'server_error');
      }
    } else {
      if (generation.status === 'failed' && generation.errorMessage) {
        return buildErrorResponse(generation.errorMessage, 502, 'server_error');
      }
      if (generation.status !== 'completed') return buildErrorResponse('Image task ' + generation.status, 409);
      url = (await getGenerationMedia(id))?.resultUrl;
    }
    if (!url) return buildErrorResponse('Missing image output', 502, 'server_error');
    return Response.json({
      created: Math.floor(generation.createdAt / 1000), data: [await imageData(id, url, format, origin)],
    }, { headers: { 'Cache-Control': 'private, no-store', Vary: 'Authorization' } });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Request ID already used')) return buildErrorResponse(error.message, 409);
    return buildErrorResponse('Image generation failed', 502, 'server_error');
  }
}
