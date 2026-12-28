'use client';

import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ScanText } from 'lucide-react';
import type { ExtractionSource } from '@/lib/extract-prompt-media';

const Dialog = dynamic(() => import('./extract-prompt-dialog'), { ssr: false });
type Suggestion = { text: string };
const Tools = createContext<{
  suggestion?: Suggestion;
  setSuggestion: (value?: Suggestion) => void;
} | null>(null);

export function PromptTools({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [suggestion, setSuggestion] = useState<Suggestion>();
  return <Tools.Provider value={enabled ? { suggestion, setSuggestion } : null}>{children}</Tools.Provider>;
}

// Keep the transfer in the authenticated layout, out of URLs, storage and browser history.
export function usePromptSuggestion(insert: (text: string) => void, busy: boolean) {
  const tools = useContext(Tools);
  const seen = useRef<Suggestion>();
  useEffect(() => {
    if (busy || !tools?.suggestion || seen.current === tools.suggestion) return;
    seen.current = tools.suggestion;
    insert(tools.suggestion.text);
    tools.setSuggestion(undefined);
  }, [busy, insert, tools]);
}

export function ExtractPromptButton({ source, onApply }: {
  source?: ExtractionSource | File;
  onApply?: () => void;
}) {
  const tools = useContext(Tools);
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  if (!tools) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog"
      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border bg-card/70 px-2.5 py-2 text-xs font-medium text-foreground/85 hover:bg-muted hover:text-foreground">
      <ScanText className="size-4" />反推提示词
    </button>
    {open && <Dialog source={source} onClose={() => setOpen(false)} onUse={(text, kind) => {
      tools.setSuggestion({ text });
      setOpen(false);
      onApply?.();
      if (pathname !== '/create') router.push('/create?mode=' + kind);
    }} />}
  </>;
}
