import type { NextRequest } from 'next/server';
import { serviceContent } from '@/lib/v1-media';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest, context: { params: { video_id: string } }) {
  return serviceContent(request, context.params.video_id, true);
}
