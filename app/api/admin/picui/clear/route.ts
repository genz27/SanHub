import { NextResponse } from 'next/server';

export function POST() {
  return NextResponse.json({ error: '旧版图片清理接口已停用' }, { status: 410 });
}
