import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getGenerationStatus } from '@/lib/db/generation-lookup-reads';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const sessionPromise = getServerSession(authOptions);
    const { id } = await params;
    const [session, generation] = await Promise.all([
      sessionPromise,
      getGenerationStatus(id),
    ]);
    if (!session?.user) {
      return NextResponse.json({ error: '请先登录' }, { status: 401 });
    }

    if (!generation) {
      return NextResponse.json({ error: '任务不存在' }, { status: 404 });
    }

    if (generation.userId !== session.user.id) {
      return NextResponse.json({ error: '无权访问此任务' }, { status: 403 });
    }

    const isCompleted = generation.status === 'completed';
    const isFailed = generation.status === 'failed' || generation.status === 'cancelled';

    const url = generation.resultUrl;

    return NextResponse.json({
      success: true,
      data: {
        id: generation.id,
        status: generation.status,
        type: generation.type,
        params: generation.params || {},
        ...(isCompleted
          ? {
              url,
              cost: generation.cost,
              createdAt: generation.createdAt,
              updatedAt: generation.updatedAt,
            }
          : isFailed
            ? { errorMessage: generation.errorMessage }
            : {
                url: '',
                progress: generation.params?.progress ?? 0,
              }),
      },
    });
  } catch (error) {
    console.error('[API] Get generation status error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '查询失败' },
      { status: 500 }
    );
  }
}
