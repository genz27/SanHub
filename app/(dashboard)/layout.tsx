import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { DashboardShell } from '@/components/layout/dashboard-shell';
import { AuthSessionProvider } from '@/components/providers/session-provider';
import { PromptTools } from '@/components/generator/prompt-tools';
import { isExtractionEnabled } from '@/lib/db/language-channel';

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [session, extractionEnabled] = await Promise.all([
    getServerSession(authOptions), isExtractionEnabled().catch(() => false),
  ]);

  if (!session) {
    redirect('/login');
  }

  return (
    <div className="min-h-dvh relative overflow-hidden">
      <AuthSessionProvider session={session}>
        <PromptTools key={session.user.id} enabled={extractionEnabled}>
          <DashboardShell user={session.user}>{children}</DashboardShell>
        </PromptTools>
      </AuthSessionProvider>
    </div>
  );
}
