import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getLanguageChannel, saveLanguageChannel } from '@/lib/db/language-channel';
import { isProtocol, parseLanguageEndpoint, type LanguageChannel } from '@/lib/language-channel';
import { readResponseBuffer } from '@/lib/safe-fetch';

export const dynamic = 'force-dynamic';

function reply(value: object, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

function describe(channel: LanguageChannel | null) {
  if (!channel) return reply({ data: null });
  const { apiKey, ...fields } = channel;
  return reply({ data: { ...fields, hasApiKey: !!apiKey } });
}

export async function GET() {
  const session = await getServerSession(authOptions);
  if (session?.user.role !== 'admin') return reply({ error: '无权限' }, 403);
  return describe(await getLanguageChannel());
}

export async function PUT(request: Request) {
  const session = await getServerSession(authOptions);
  if (session?.user.role !== 'admin') return reply({ error: '无权限' }, 403);
  let channel: LanguageChannel;
  const previous = await getLanguageChannel();
  try {
    const body = JSON.parse((await readResponseBuffer(new Response(request.body), 8192)).toString('utf8'));
    const { protocol, baseUrl, apiKey = '', enabled } = body;
    if (!isProtocol(protocol) || typeof enabled !== 'boolean' || typeof baseUrl !== 'string' ||
        typeof apiKey !== 'string' || apiKey.length > 500 || /[^\x21-\x7e]/.test(apiKey) ||
        Object.keys(body).some(k => !['protocol', 'baseUrl', 'apiKey', 'enabled'].includes(k))) {
      return reply({ error: '请检查渠道参数和密钥格式' }, 400);
    }
    const address = parseLanguageEndpoint(baseUrl, protocol);
    if (!apiKey && (!previous?.apiKey || previous.baseUrl !== address.baseUrl)) {
      return reply({ error: '首次配置或变更 API 地址时请填写密钥' }, 400);
    }
    channel = { protocol, baseUrl: address.baseUrl, apiKey: apiKey || previous!.apiKey, enabled };
  } catch {
    return reply({ error: 'API 地址无效，或路径与所选协议不匹配' }, 400);
  }
  try {
    if (!await saveLanguageChannel(channel, previous)) return reply({ error: '配置已变化，请刷新后再试' }, 409);
    return describe(channel);
  } catch {
    return reply({ error: '保存失败，请刷新后重试' }, 500);
  }
}
