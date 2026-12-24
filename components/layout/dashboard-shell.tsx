import styles from './studio.module.css';
import type { SafeUser } from '@/types';
import { FlowLines } from '@/components/ui/animated-background';
import { Header } from '@/components/layout/header';
import { Sidebar } from '@/components/layout/sidebar';
import { AnnouncementBanner } from '@/components/ui/announcement';

interface DashboardShellProps {
  user: SafeUser;
  children: React.ReactNode;
}

export function DashboardShell({ user, children }: DashboardShellProps) {
  return (
    <div className={`app-frame ${styles.shell}`}>
      <FlowLines variant="app" />
      <Header user={user} />
      <div className="flex relative min-h-screen">
        <Sidebar user={user} />
        <main className="flex-1 min-w-0 lg:ml-56 mt-14 p-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] lg:px-8 lg:py-[22px]">
          <AnnouncementBanner />
          {children}
        </main>
      </div>
    </div>
  );
}
