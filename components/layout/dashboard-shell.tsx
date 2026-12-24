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
    <div className={`app-frame max-lg:flex max-lg:h-dvh max-lg:flex-col ${styles.shell}`}>
      <FlowLines variant="app" />
      <Header user={user} />
      <div className="relative flex min-h-0 flex-1 lg:min-h-screen">
        <Sidebar user={user} />
        <main className="flex-1 min-w-0 lg:ml-56 mt-14 p-2 min-[361px]:p-4 max-lg:overflow-y-auto lg:px-8 lg:py-[22px]">
          <AnnouncementBanner />
          {children}
        </main>
      </div>
    </div>
  );
}
