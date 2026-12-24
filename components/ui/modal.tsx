'use client';

import { type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  icon?: ReactNode;
  children: ReactNode;
  size?: 'md' | 'lg' | 'xl' | 'full';
}

export function Modal({ open, onClose, title, icon, children, size = 'lg' }: ModalProps) {
  const sizeClasses = {
    md: 'max-w-lg',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
    full: 'max-w-6xl',
  };

  return (
    <Dialog.Root open={open} onOpenChange={value => { if (!value) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/75" />
        <Dialog.Content aria-describedby={undefined}
          className={`app-modal fixed left-1/2 top-1/2 z-[71] flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border bg-card shadow-2xl ${sizeClasses[size]}`}>
          {/* Header */}
          <div className="flex items-center justify-between p-5 border-b border-border/70 shrink-0">
            <div className="flex items-center gap-3">
              {icon && (
                <div className="w-9 h-9 bg-white/10 rounded-xl flex items-center justify-center">
                  {icon}
                </div>
              )}
              <Dialog.Title className="text-lg font-semibold text-foreground">{title}</Dialog.Title>
            </div>
            <button
              aria-label="关闭窗口" onClick={onClose}
              className="p-2 text-foreground/40 hover:text-foreground hover:bg-card/70 rounded-xl transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Content */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
            {children}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
