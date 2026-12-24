import Link from 'next/link';
import { ArrowUpRight, Image as ImageIcon, Video } from 'lucide-react';
import { getPublicSiteConfig } from '@/lib/site-config';
import { FlowLines } from '@/components/ui/animated-background';
import { Brand, Headline } from '@/components/ui/brand';
import styles from './home.module.css';

export default async function LandingPage() {
  const site = await getPublicSiteConfig();

  return (
    <div className={styles.page}>
      <FlowLines />
      <header className={styles.header}>
        <Brand name={site.siteName} />
        <Link prefetch={false} href="/login" className={styles.login}>
          登录 <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden="true" />
        </Link>
      </header>

      <main className={styles.hero}>
        <div className={styles.media}>
          <ImageIcon size={15} strokeWidth={1.4} aria-hidden="true" />
          图像生成
          <span aria-hidden="true" />
          <Video size={16} strokeWidth={1.4} aria-hidden="true" />
          视频生成
        </div>
        <h1>
          <Headline title={site.siteTagline} />
        </h1>
        <p>{site.siteSubDescription}</p>
        <Link prefetch={false} href={site.registerEnabled ? '/register' : '/create'} className={styles.start}>
          开始创作
          <span><ArrowUpRight size={18} strokeWidth={1.8} aria-hidden="true" /></span>
        </Link>
      </main>

      <footer className={styles.footer}>
        <p>{site.copyright} · {site.poweredBy}</p>
        <div>
          <a href="https://github.com/genz27/sanhub" target="_blank" rel="noopener noreferrer">
            GitHub <ArrowUpRight aria-hidden="true" size={13} strokeWidth={1.6} />
          </a>
          <span>{site.contactEmail}</span>
        </div>
      </footer>
    </div>
  );
}
