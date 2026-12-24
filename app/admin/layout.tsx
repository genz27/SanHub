import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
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
    <div className="min-h-screen relative">
      <AuthSessionProvider session={session}>
        <div className="flex relative z-10">
          <AdminSidebar />
          <main className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8 pt-16 lg:pt-8 min-h-screen">
            {children}
          </main>
        </div>
      </AuthSessionProvider>
    </div>
  );
}

