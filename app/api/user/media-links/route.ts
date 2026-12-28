import { getServerSession } from 'next-auth';
import { NextResponse } from 'next/server';
import { authOptions } from '@/lib/auth';
import { maxLinkBatch, renewMediaLinks, validMediaId } from '@/lib/media-links';
import { checkRateLimit, RateLimitConfig } from '@/lib/rate-limit';
import { readResponseBuffer } from '@/lib/safe-fetch';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export async function POST(request: Request) {
  const userId = (await getServerSession(authOptions))?.user?.id;
  if (!userId) return new NextResponse(null, { status: 401, headers });
  const limit = checkRateLimit(request, RateLimitConfig.API, 'media-links:' + userId);
  if (!limit.allowed) return new NextResponse(null, { status: 429, headers: { ...headers, ...limit.headers } });
  if (!request.headers.get('content-type')?.match(/^application\/json(?:;|$)/i) ||
      request.headers.get('sec-fetch-site') === 'cross-site') {
    return new NextResponse(null, { status: 400, headers });
  }
  let ids: string[];
  try {
    const payload = await readResponseBuffer(new Response(request.body, { headers: request.headers }), 16384);
    const data = JSON.parse(payload.toString('utf8'));
    if (!Array.isArray(data?.ids) || !data.ids.length || data.ids.length > maxLinkBatch ||
        !data.ids.every((id: unknown) => typeof id === 'string' && validMediaId.test(id))) {
      return new NextResponse(null, { status: 400, headers });
    }
    ids = Array.from(new Set<string>(data.ids));
  } catch {
    return new NextResponse(null, { status: 400, headers });
  }
  try {
    return NextResponse.json({ success: true, data: await renewMediaLinks(userId, ids) }, { headers });
  } catch {
    return new NextResponse(null, { status: 503, headers: { ...headers, 'Retry-After': '5' } });
  }
}
