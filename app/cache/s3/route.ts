import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';

export const dynamic = 'force-dynamic';

// Bucket keys do not establish ownership. All objects are served by generation ID.
export async function GET() {
  const session = await getServerSession(authOptions);
  return new Response(null, { status: session?.user ? 410 : 401, headers: { 'Cache-Control': 'private, no-store' } });
}

export const HEAD = GET;
