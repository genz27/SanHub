import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json({ error: 'Use /api/generate/image with a configured modelId' }, { status: 410 });
}
