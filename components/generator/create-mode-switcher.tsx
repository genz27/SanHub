import { Image as ImageIcon, Video } from 'lucide-react';
import type { MediaKind } from '@/lib/media-providers';
import { cn } from '@/lib/utils';

const CREATE_TABS: Array<{
  id: MediaKind;
  label: string;
  icon: typeof ImageIcon;
}> = [
  {
    id: 'image',
    label: '图片创作',
    icon: ImageIcon,
  },
  {
    id: 'video',
    label: '视频创作',
    icon: Video,
  },
];

export function CreateModeSwitcher({
  mode,
  onChange,
  disabled,
}: {
  mode: MediaKind;
  disabled?: boolean;
  onChange: (mode: MediaKind) => void;
}) {
  return (
    <div className="relative inline-flex w-full items-center rounded-lg border border-white/10 bg-white/[0.03] p-1 sm:w-auto">
      {CREATE_TABS.map((tab) => {
        const isActive = mode === tab.id;

        return (
          <button
            key={tab.id}
            type="button"
            disabled={disabled}
            aria-pressed={isActive}
            onClick={() => onChange(tab.id)}
            className={cn(
              'relative flex h-8 min-w-0 flex-1 items-center justify-center gap-2 rounded-md px-3 text-xs font-medium sm:min-w-[120px]',
              isActive
                ? 'bg-foreground text-background shadow-sm'
                : 'text-muted-foreground hover:bg-white/[0.04] hover:text-foreground'
            )}
          >
            <tab.icon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}
