import type { NextRequest } from 'next/server';
import { requireApiKey, serviceModels } from '@/lib/v1-media';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const models = await serviceModels();
  return Response.json({
    object: 'list',
    data: models.map(model => ({
      id: model.publicId, object: 'model', created: 0, owned_by: model.channelType, type: model.kind,
    })),
  }, { headers: { 'Cache-Control': 'no-store' } });
}
