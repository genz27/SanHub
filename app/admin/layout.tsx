import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { FlowLines } from '@/components/ui/animated-background';
import { AdminSidebar } from '@/components/admin/sidebar';
import { AuthSessionProvider } from '@/components/providers/session-provider';

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession(authOptions);

  if (!session) {
    redirect('/login');
  }

  // admin 和 moderator 都可以访问后台
  if (session.user.role !== 'admin' && session.user.role !== 'moderator') {
    redirect('/');
  }

  return (
    <div className="app-frame admin-frame">
      <FlowLines variant="app" />
      <AuthSessionProvider session={session}>
        <div className="flex relative mx-auto max-w-[1760px]">
          <AdminSidebar />
          <main className="min-w-0 flex-1 px-4 pb-10 pt-20 sm:px-6 lg:px-9 lg:pt-9 min-h-screen">
            {children}
          </main>
        </div>
      </AuthSessionProvider>
    </div>
  );
}

