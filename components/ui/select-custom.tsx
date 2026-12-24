'use client';

import type { ReactNode } from 'react';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';

interface SelectOption {
  value: string;
  label: string;
  description?: string;
  highlight?: boolean;
  icon?: ReactNode;
  textValue?: string;
}

interface CustomSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SelectOption[];
  label?: string;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  compact?: boolean;
}

// Radix reserves an empty value for clearing. Some filters use it for "all".
const encode = (value: string) => ':' + value;

export function CustomSelect({
  value,
  onValueChange,
  options,
  label,
  placeholder = '请选择',
  className,
  disabled = false,
  compact = false,
}: CustomSelectProps) {
  const selected = options.find(option => option.value === value);
  const detailed = options.some(option => option.description);
  return (
    <Select.Root value={selected ? encode(selected.value) : ''} onValueChange={next => onValueChange(next.slice(1))}
      disabled={disabled || !options.length}>
      <Select.Trigger
        type="button"
        aria-label={label || placeholder}
        title={selected?.label}
        className={cn(
          'group inline-flex min-w-0 max-w-full items-center justify-between border border-white/15 bg-[#111] text-left text-foreground outline-none transition-colors',
          'hover:border-white/30 hover:bg-[#181818] focus-visible:border-white/60 data-[state=open]:border-white/45 data-[state=open]:bg-[#1a1a1a] disabled:cursor-not-allowed disabled:opacity-50',
          compact ? 'h-7 w-auto gap-1 rounded-md px-1.5 text-xs tabular-nums' : 'w-full gap-2 rounded-xl px-3 py-2.5 text-sm',
          className
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          {!compact && selected?.icon && <span aria-hidden className="shrink-0 text-white/65">{selected.icon}</span>}
          <span className="truncate font-medium">
            <Select.Value placeholder={placeholder}>{selected?.label}</Select.Value>
          </span>
        </span>
        <Select.Icon asChild>
          <ChevronDown aria-hidden className={cn(
            'shrink-0 text-white/60 motion-safe:transition-transform group-data-[state=open]:rotate-180',
            compact ? 'h-3.5 w-3.5' : 'h-4 w-4'
          )} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          side={detailed || compact ? 'top' : 'bottom'}
          align="start"
          sideOffset={6}
          collisionPadding={10}
          hideWhenDetached
          aria-label={label || placeholder}
          style={{
            minWidth: 'min(var(--radix-select-trigger-width), calc(100vw - 20px))',
            maxWidth: 'min(26rem, calc(100vw - 20px))',
            maxHeight: 'min(22rem, var(--radix-select-content-available-height))',
          }}
          className="z-[120] overflow-hidden rounded-xl border border-white/15 bg-[#141414] text-[#f5f5f5] shadow-[0_12px_38px_#000a,inset_0_1px_0_#ffffff08]"
        >
          <Select.ScrollUpButton className="flex h-6 items-center justify-center text-white/60">
            <ChevronUp size={14} />
          </Select.ScrollUpButton>
          <Select.Viewport
            className="overscroll-contain p-1"
            style={{ minWidth: compact ? '8rem' : detailed ? 'min(17rem, calc(100vw - 22px))' : '10rem' }}
          >
            {options.map(option => (
              <Select.Item
                key={option.value}
                value={encode(option.value)}
                textValue={option.textValue || option.label}
                className={cn(
                  'relative flex min-h-10 cursor-pointer select-none items-center gap-2.5 rounded-lg py-2 pl-2.5 pr-8 text-left outline-none',
                  'data-[state=checked]:bg-white/[0.08] data-[highlighted]:bg-white/[0.14] data-[highlighted]:text-white',
                  compact ? 'text-[13px] tabular-nums sm:min-h-8' : 'text-sm'
                )}
              >
                {option.icon && <span aria-hidden className="flex w-5 shrink-0 justify-center text-white/75">{option.icon}</span>}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 font-medium leading-5 [overflow-wrap:anywhere]">
                    <Select.ItemText>{option.label}</Select.ItemText>
                    {option.highlight && <Sparkles aria-hidden size={13} className="shrink-0" />}
                  </span>
                  {option.description && (
                    <span className="mt-0.5 line-clamp-2 text-xs leading-4 text-white/60 [overflow-wrap:anywhere]">
                      {option.description}
                    </span>
                  )}
                </span>
                <Select.ItemIndicator className="absolute right-2.5 text-white">
                  <Check size={15} strokeWidth={2} />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
          <Select.ScrollDownButton className="flex h-6 items-center justify-center text-white/60">
            <ChevronDown size={14} />
          </Select.ScrollDownButton>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
