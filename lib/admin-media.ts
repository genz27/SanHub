import { NextResponse, type NextRequest } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from './auth';
import { getImageChannel, importImageModels } from './db/image-channels';
import { getVideoChannel, importVideoModels } from './db/video-channels';
import { apiBase, imageDefaults, modelBase, supportsProvider, videoDefaults, type MediaKind } from './media-providers';
import { listProviderModels } from './native-api';

export function safeRecord<T extends { apiKey?: string }>({ apiKey, ...fields }: T) {
  return { ...fields, hasApiKey: !!apiKey };
}

export function validEndpoint(type: string, value: string | undefined) {
  try {
    apiBase(type, value ?? '');
    return true;
  } catch {
    return false;
  }
}

function error(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function validModelSettings(
  kind: MediaKind,
  settings: { channelId: string; apiModel: string; baseUrl?: string; apiKey?: string }
) {
  try {
    if (typeof settings.channelId !== 'string' ||
        (settings.apiKey !== undefined && (typeof settings.apiKey !== 'string' || /[\r\n]/.test(settings.apiKey)))) {
      return false;
    }
    const channel = await getChannel(kind, settings.channelId);
    if (!channel) return false;
    modelBase(channel.type, kind, settings.baseUrl || channel.baseUrl, settings.apiModel);
    return true;
  } catch {
    return false;
  }
}

async function getChannel(kind: MediaKind, id: string) {
  return kind === 'image' ? getImageChannel(id) : getVideoChannel(id);
}

export async function listModels(request: NextRequest, kind: MediaKind) {
  const session = await getServerSession(authOptions);
  if (session?.user?.role !== 'admin') return error('Unauthorized', 403);
  const id = request.nextUrl.searchParams.get('channelId');
  if (!id) return error('Missing channel');
  const channel = await getChannel(kind, id);
  if (!channel || !supportsProvider(channel.type, kind)) return error('Unsupported provider');
  try {
    const models = await listProviderModels(channel, kind);
    return NextResponse.json({ success: true, data: models }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return error(e instanceof Error ? e.message : 'Model discovery failed', 502);
  }
}

export async function importModels(request: NextRequest, kind: MediaKind) {
  const session = await getServerSession(authOptions);
  if (session?.user?.role !== 'admin') return error('Unauthorized', 403);
  const body = await request.json().catch(() => null);
  if (typeof body?.channelId !== 'string' || !Array.isArray(body.modelIds) ||
      !body.modelIds.length || body.modelIds.length > 200) return error('Select 1–200 models');
  const channelId = body.channelId;
  const channel = await getChannel(kind, channelId);
  if (!channel || !supportsProvider(channel.type, kind)) return error('Unsupported provider');
  const ids = Array.from(new Set<string>(body.modelIds));
  try {
    for (const id of ids) modelBase(channel.type, kind, channel.baseUrl, id);
  } catch {
    return error('Invalid model selection or endpoint');
  }
  const common = ids.map((apiModel, sortOrder) => ({
    apiModel, channelId, name: apiModel.slice(0, 100), description: '', enabled: true, sortOrder,
  }));
  const created = kind === 'image'
    ? await importImageModels(common.map(m => ({ ...m, ...imageDefaults(channel.type, m.apiModel) })))
    : await importVideoModels(common.map(m => ({ ...m, ...videoDefaults(channel.type, m.apiModel) })));
  return NextResponse.json({ success: true, data: { created, skipped: ids.length - created } });
}
