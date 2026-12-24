import type { NextRequest } from 'next/server';
import { getVideoModelWithChannel } from '@/lib/db/video-catalog-runtime';
import { admitGeneration, validRequestId } from '@/lib/db/generation-client-request';
import { MAX_REFERENCE_BYTES, validReference } from '@/lib/media-input';
import { assertPromptsAllowed } from '@/lib/prompt-blocklist';
import { resolveVideoOptions } from '@/lib/sora';
import { runVideo } from '@/lib/video-task';
import { buildErrorResponse, parseDataUrl } from '@/lib/v1';
import { requireApiKey, SERVICE_OWNER, serviceModels, videoStatus } from '@/lib/v1-media';

export const dynamic = 'force-dynamic';
export const maxDuration = 900;

export async function POST(request: NextRequest) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const clientRequestId = request.headers.get('Idempotency-Key') ?? undefined;
  if (!validRequestId(clientRequestId)) return buildErrorResponse('Invalid Idempotency-Key', 400);
  let body;
  try {
    body = request.headers.get('content-type')?.includes('multipart/form-data')
      ? Object.fromEntries(await request.formData()) : await request.json();
  } catch {
    return buildErrorResponse('Invalid request body', 400);
  }
  if (typeof body?.prompt !== 'string' || !body.prompt.trim() || typeof body.model !== 'string') {
    return buildErrorResponse('Model and prompt are required', 400);
  }
  const prompt = body.prompt.trim();
  const selected = (await serviceModels()).find(item => item.kind === 'video' &&
    (item.publicId === body.model || item.id === body.model));
  const config = selected && await getVideoModelWithChannel(selected.id);
  if (!config) return buildErrorResponse('Unknown video model', 400);
  const { model } = config;
  const size = body.size;
  if (size && !['1280x720', '720x1280'].includes(size)) return buildErrorResponse('Invalid size', 400);
  const ratio = size === '720x1280' ? '9:16' : '16:9';
  const aspectRatio = size ? model.aspectRatios.find(a => a.value === ratio || a.label === ratio)?.value
    : model.defaultAspectRatio;
  if (!aspectRatio) return buildErrorResponse('Unsupported aspect ratio', 400);
  const duration = body.seconds == null ? model.defaultDuration : String(body.seconds) + 's';
  const files = [];
  try {
    resolveVideoOptions(config, { duration, aspectRatio });
    await assertPromptsAllowed([prompt]);
    const reference = body.input_reference;
    if (reference != null) {
      const image = typeof reference === 'string' ? parseDataUrl(reference)
        : reference instanceof Blob && reference.size <= MAX_REFERENCE_BYTES
          ? { mimeType: reference.type, data: Buffer.from(await reference.arrayBuffer()).toString('base64') } : null;
      if (!validReference(image)) return buildErrorResponse('Invalid input_reference', 400);
      files.push(image);
    }
    if (!(files.length ? model.features.imageToVideo : model.features.textToVideo)) {
      return buildErrorResponse('Unsupported video mode', 400);
    }
  } catch (error) {
    return buildErrorResponse((error as Error).message, 400);
  }
  const params = { modelId: model.id, model: model.apiModel, modelName: model.name, imageCount: files.length, aspectRatio, duration, clientRequestId };
  try {
    const { generation, created } = await admitGeneration({
      userId: SERVICE_OWNER, type: 'sora-video', prompt, params, resultUrl: '', cost: 0, status: 'pending',
    }, false);
    if (created) {
      void runVideo(generation, { ...params, prompt, files }, config, request.nextUrl.origin)
        .catch(error => console.error('Video settlement failed', generation.id, error));
    }
    return Response.json(videoStatus(generation), { status: created ? 201 : 200 });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Request ID already used')) return buildErrorResponse(error.message, 409);
    return buildErrorResponse('Video submission failed', 500, 'server_error');
  }
}
