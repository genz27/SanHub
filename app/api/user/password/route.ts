import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { verifyPassword } from '@/lib/db/user-credentials';
import { updateUser } from '@/lib/db/user-writes';

export async function POST(request: NextRequest) {
  try {
    const [session, body] = await Promise.all([
      getServerSession(authOptions),
      request.json(),
    ]);
    
    if (!session?.user) {
      return NextResponse.json({ error: '请先登录' }, { status: 401 });
    }

    const { currentPassword, newPassword } = body;
    
    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      return NextResponse.json({ error: '新密码至少 6 个字符' }, { status: 400 });
    }

    const email = session.user.email;
    if (!email || typeof currentPassword !== 'string' || !currentPassword ||
        !await verifyPassword(email, currentPassword)) {
      return NextResponse.json({ error: '当前密码错误' }, { status: 400 });
    }

    await updateUser(session.user.id, { password: newPassword });
    
    return NextResponse.json({ success: true, message: '密码修改成功' });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '修改失败' },
      { status: 500 }
    );
  }
}
