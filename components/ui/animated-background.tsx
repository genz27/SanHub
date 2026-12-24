import styles from './flow-lines.module.css';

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

export function FlowLines({ variant = 'home' }: { variant?: 'home' | 'auth' | 'app' }) {
  return (
    <div aria-hidden="true" className={styles.lines} data-flow={variant}>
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
      {variant !== 'app' && (
        <svg viewBox="0 0 1440 800" preserveAspectRatio="none" fill="none">
          <path d={veil} stroke="white" strokeWidth=".75" strokeOpacity=".2" />
        </svg>
      )}
    </div>
  );
}
