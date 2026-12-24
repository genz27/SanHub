import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json({ error: 'Chat generation is disabled' }, { status: 410 });
}
