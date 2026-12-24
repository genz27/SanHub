import { listModels, importModels } from '@/lib/admin-media';
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  return listModels(request, 'image');
}

export function POST(request: NextRequest) {
  return importModels(request, 'image');
}
