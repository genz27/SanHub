import type { NextRequest } from 'next/server';
import { buildErrorResponse } from '@/lib/v1';
import { requireApiKey, serviceVideo, videoStatus } from '@/lib/v1-media';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, context: { params: { video_id: string } }) {
  const denied = requireApiKey(request);
  if (denied) return denied;
  const generation = await serviceVideo(context.params.video_id);
  if (!generation) return buildErrorResponse('Video not found', 404);
  return Response.json(videoStatus(generation), { headers: { 'Cache-Control': 'no-store' } });
}
