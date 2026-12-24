import { AuthSessionProvider } from '@/components/providers/session-provider';
import { FlowLines } from '@/components/ui/animated-background';
import { Brand, Headline } from '@/components/ui/brand';
import { getPublicSiteConfig } from '@/lib/site-config';
import styles from './auth.module.css';

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const site = await getPublicSiteConfig();
  return (
    <div className={`app-frame ${styles.shell}`}>
      <FlowLines variant="auth" />
      <header><Brand name={site.siteName} /></header>
      <main>
        <div className={styles.intro} aria-hidden="true">
          <Headline title={site.siteTagline} />
        </div>
        <div className={styles.panel}>
          <AuthSessionProvider>{children}</AuthSessionProvider>
        </div>
      </main>
      <footer>{site.copyright}</footer>
    </div>
  );
}
