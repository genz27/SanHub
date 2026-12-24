import type { NextRequest } from 'next/server';
import { submitImage } from '@/lib/v1-images';

export const dynamic = 'force-dynamic';
export const maxDuration = 600;

export function POST(request: NextRequest) {
  return submitImage(request, false);
}
