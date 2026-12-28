import { createHash } from 'node:crypto';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { admitGeneration } from '@/lib/db/generation-client-request';
import { updateGeneration } from '@/lib/db/generation-mutations';
import { getLanguageChannel } from '@/lib/db/language-channel';
import { extractionRate, maxExtractionBytes } from '@/lib/extract-prompt';
import { parseExtraction } from '@/lib/extract-prompt-image';
import { languageChannelId, languageModel } from '@/lib/language-channel';
import { extractVisionPrompt } from '@/lib/language-vision';
import { ProviderError } from '@/lib/provider-error';
import { rateLimiter } from '@/lib/rate-limit';
import { readResponseBuffer } from '@/lib/safe-fetch';

export const dynamic = 'force-dynamic';
export const maxDuration = 75;

const active = new Set<string>();
const maxBody = Math.ceil(maxExtractionBytes * 4 / 3) + 4096;

function error(message: string, status: number, retryAfter?: number) {
  return Response.json({ error: message }, { status, headers: {
    'Cache-Control': 'no-store', ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}),
  } });
}

export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return error('请先登录', 401);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    return error('请求格式错误', 415);
  }
  if (active.has(userId)) return error('反推任务正在处理，请稍候', 429, 5);
  const rate = rateLimiter.check('extract:' + userId, extractionRate, 60);
  if (!rate.allowed) return error('反推次数已达每分钟上限，请稍后再试', 429, Math.ceil((rate.resetAt - Date.now()) / 1000));

  active.add(userId);
  let id: string | undefined;
  try {
    const channel = await getLanguageChannel();
    if (!channel?.enabled || !channel.apiKey) return error('提示词反推暂未开启', 503);
    let media;
    try {
      if (Number(request.headers.get('content-length')) > maxBody) return error('画面数据过大', 413);
      const bytes = await readResponseBuffer(new Response(request.body), maxBody);
      media = parseExtraction(JSON.parse(bytes.toString('utf8')));
    } catch {
      return error('请使用有效图片或视频画面，压缩后合计不超过 5 MB', 400);
    }

    const digest = createHash('sha256').update(media.kind);
    for (const frame of media.frames) digest.update(frame);
    // Reuse the durable intent without charging credits, storing pictures or adding feed cards.
    const admission = await admitGeneration({
      userId, type: 'extract-prompt', cost: 0, prompt: '', resultUrl: '', status: 'pending',
      params: {
        kind: 'extract-prompt', model: languageModel, modelId: languageChannelId, modelName: channel.protocol,
        clientRequestId: 'extract:' + media.requestId, referenceDigest: digest.digest('hex'),
        duration: media.seconds?.toString(),
      },
    }, false);
    if (!admission.created) return error('此请求已提交，请勿重复发送', 409);
    id = admission.generation.id;
    if (!await updateGeneration(id, { status: 'processing' }, userId)) return error('任务已结束', 409);
    const prompt = await extractVisionPrompt(channel, media, request.signal);
    if (!await updateGeneration(id, { status: 'completed' }, userId)) return error('任务已结束', 409);
    return Response.json({ success: true, data: { prompt, cost: 0 } }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (cause) {
    if (cause instanceof Error && cause.message.startsWith('Request ID already used')) return error('反推请求编号冲突', 409);
    const message = cause instanceof ProviderError ? cause.message : '反推暂不可用，请稍后再试';
    if (id) await updateGeneration(id, { status: 'failed', errorMessage: message }, userId);
    if (cause instanceof ProviderError && (cause.httpStatus === 429 || cause.httpStatus === 503)) {
      return error(message, cause.httpStatus, 30);
    }
    return error(message, cause instanceof ProviderError ? 502 : 500);
  } finally {
    active.delete(userId);
  }
}
