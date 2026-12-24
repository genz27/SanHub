import Link from 'next/link';
import { DEFAULT_SITE_TAGLINE } from '@/lib/site-copy';

export function Brand({ name }: { name: string }) {
  return (
    <Link href="/" className="site-brand" aria-label={name}>
      <svg aria-hidden="true" viewBox="0 0 36 36" width="34" height="34" fill="none">
        <path
          d="M3 16C11 16 12 4 21 4h12M3 22C16 22 14 10 25 10h8M3 28h8c11 0 9-12 22-12M3 34h12c9 0 10-12 18-12"
          stroke="currentColor" strokeWidth="3.2" strokeLinecap="round"
        />
      </svg>
      <span className="truncate">{name}</span>
    </Link>
  );
}

export function Headline({ title }: { title: string }) {
  return title === DEFAULT_SITE_TAGLINE
    ? <>Let Imagination <em>Come Alive</em></>
    : <>{title}</>;
}
