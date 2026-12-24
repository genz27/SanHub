import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { FlowLines } from '@/components/ui/animated-background';
import { Brand, Headline } from '@/components/ui/brand';
import { getPublicSiteConfig } from '@/lib/site-config';
import styles from './auth.module.css';

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const [session, site] = await Promise.all([getServerSession(authOptions), getPublicSiteConfig()]);
  if (session?.user) redirect('/create');

  return (
    <div className={`app-frame ${styles.shell}`}>
      <FlowLines variant="auth" />
      <header><Brand name={site.siteName} /></header>
      <main>
        <div className={styles.intro} aria-hidden="true">
          <Headline title={site.siteTagline} />
        </div>
        <div className={styles.panel}>
          {children}
        </div>
      </main>
      <footer>{site.copyright}</footer>
    </div>
  );
}
