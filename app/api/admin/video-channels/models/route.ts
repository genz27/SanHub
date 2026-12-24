import { listModels, importModels } from '@/lib/admin-media';
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  return listModels(request, 'video');
}

export function POST(request: NextRequest) {
  return importModels(request, 'video');
}
