import * as React from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';

interface SelectOption {
  value: string;
  label: string;
  description?: string;
  highlight?: boolean;
  icon?: React.ReactNode;
}

interface CustomSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

export function CustomSelect({
  value,
  onValueChange,
  options,
  placeholder = 'Select an option',
  className,
  disabled = false,
}: CustomSelectProps) {
  const selectedOption = options.find((opt) => opt.value === value);

  return (
    <SelectPrimitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectPrimitive.Trigger
        className={cn(
          "flex items-center justify-between w-full px-3 py-2 text-sm bg-card/60 border rounded-lg transition-all outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50",
          selectedOption?.highlight 
            ? "border-foreground/40 hover:border-foreground/60" 
            : "border-border hover:border-foreground/30 hover:bg-card",
          className
        )}
      >
        <SelectPrimitive.Value placeholder={placeholder}>
          {selectedOption && (
            <div className="min-w-0 flex flex-col items-start text-left leading-tight">
              <span className={cn("max-w-full font-medium block truncate", selectedOption.highlight && "text-foreground")}>
                {selectedOption.label}
              </span>
            </div>
          )}
        </SelectPrimitive.Value>
        <SelectPrimitive.Icon>
          <ChevronDown className="w-4 h-4 opacity-50" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>

      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          className="relative z-50 min-w-[8rem] max-w-[calc(100vw-2rem)] max-h-[var(--radix-select-content-available-height)] overflow-hidden rounded-lg border border-border/70 bg-card/95 text-foreground shadow-xl backdrop-blur-md animate-in fade-in-0 zoom-in-95"
          position="popper"
          sideOffset={5}
        >
          <SelectPrimitive.Viewport className="p-1">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                className={cn(
                  "relative flex break-all flex-col w-full cursor-pointer select-none rounded-md py-2 pl-3 pr-9 text-sm outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
                  option.highlight && "bg-accent focus:bg-accent"
                )}
              >
                <div className="flex items-center gap-2">
                  {option.highlight && <Sparkles className="w-3.5 h-3.5 text-foreground shrink-0" />}
                  <span className={cn("font-medium", option.highlight && "text-foreground")}>
                    {option.label}
                  </span>
                </div>
                
                {option.description && (
                  <span className="text-xs text-foreground/50 mt-0.5 line-clamp-1 block">
                    {option.description}
                  </span>
                )}

                <span className="absolute right-2 top-2.5 flex h-3.5 w-3.5 items-center justify-center">
                  <SelectPrimitive.ItemIndicator>
                    <Check className="h-4 w-4 text-foreground" />
                  </SelectPrimitive.ItemIndicator>
                </span>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
