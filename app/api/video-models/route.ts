import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getSafeVideoModels } from '@/lib/db/video-catalog';

export const dynamic = 'force-dynamic';

// GET - 获取可用的视频模型列表（不含敏感信息）
export async function GET(request: NextRequest) {
  try {
    const fields = request.nextUrl.searchParams.get('fields');
    const [session, models] = await Promise.all([
      getServerSession(authOptions),
      getSafeVideoModels(true),
    ]);
    if (!session?.user) {
      return NextResponse.json({ error: '请先登录' }, {
        status: 401,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    return NextResponse.json({
      success: true,
      data: {
        models: fields === 'badges'
          ? models.map(({ id, name, apiModel, channelType }) => ({ id, name, apiModel, channelType }))
          : models,
      },
    }, {
      headers: { 'Cache-Control': 'private, max-age=60' },
    });
  } catch (error) {
    console.error('[API] Get safe video models error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '获取失败' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
