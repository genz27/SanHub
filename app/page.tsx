import Link from 'next/link';
import { ArrowUpRight, Image as ImageIcon, Video } from 'lucide-react';
import { getPublicSiteConfig } from '@/lib/site-config';
import { DEFAULT_SITE_TAGLINE } from '@/lib/site-copy';
import styles from './home.module.css';

// Batch the strands into two paths. Only their enclosing layers move.
function strands(count: number, curve: (t: number) => string) {
  return Array.from({ length: count }, (_, i) => curve(i / (count - 1))).join('');
}

const ribbon = strands(44, (t) => {
  const p = Math.round(400 * t) / 4;
  return `M-140 ${254 + 4 * p}C${126 + p} ${-42 + 6 * p} ${288 - p} ${830 + p} ${798 - 2 * p} ${708 - p}
    S${1174 + p} ${42 + 6 * p} 1580 ${288 + 3 * p}`;
});

const veil = strands(23, (t) => {
  const p = Math.round(400 * t) / 4;
  return `M-140 ${512 - 3 * p}C${160 + p} ${844 - 4 * p} ${438 - p} ${530 + 3 * p} 858 ${682 + p}
    S1250 ${634 - 5 * p} 1580 ${496 - 3 * p}`;
});

function FlowLines() {
  return (
    <div aria-hidden="true" className={styles.lines}>
      <svg viewBox="0 0 1440 800" preserveAspectRatio="none" fill="none">
        <defs>
          <linearGradient id="silk">
            <stop stopColor="white" stopOpacity=".24" />
            <stop offset=".18" stopColor="white" stopOpacity=".65" />
            <stop offset=".42" stopColor="white" stopOpacity=".14" />
            <stop offset=".56" stopColor="white" stopOpacity=".38" />
            <stop offset=".74" stopColor="white" stopOpacity=".18" />
            <stop offset=".89" stopColor="white" stopOpacity=".7" />
            <stop offset="1" stopColor="white" stopOpacity=".15" />
          </linearGradient>
        </defs>
        <path d={ribbon} stroke="url(#silk)" strokeWidth=".85" />
      </svg>
      <svg viewBox="0 0 1440 800" preserveAspectRatio="none" fill="none">
        <path d={veil} stroke="white" strokeWidth=".75" strokeOpacity=".2" />
      </svg>
    </div>
  );
}

export default async function LandingPage() {
  const site = await getPublicSiteConfig();

  return (
    <div className={styles.page}>
      <FlowLines />
      <header className={styles.header}>
        <Link href="/" className={styles.brand}>
          <svg aria-hidden="true" viewBox="0 0 36 36" width="34" height="34" fill="none">
            <path
              d="M3 16C11 16 12 4 21 4h12M3 22C16 22 14 10 25 10h8M3 28h8c11 0 9-12 22-12M3 34h12c9 0 10-12 18-12"
              stroke="currentColor" strokeWidth="3.2" strokeLinecap="round"
            />
          </svg>
          {site.siteName}
        </Link>
        <Link href="/login" className={styles.login}>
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
          {site.siteTagline === DEFAULT_SITE_TAGLINE ? (
            <>Let Imagination <em>Come Alive</em></>
          ) : site.siteTagline}
        </h1>
        <p>{site.siteSubDescription}</p>
        <Link href={site.registerEnabled ? '/register' : '/create'} className={styles.start}>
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
