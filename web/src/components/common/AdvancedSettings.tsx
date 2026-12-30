import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import type { ReactNode } from 'react';

interface AdvancedSettingsProps {
  children: ReactNode;
  /** Overrides both wordings at once, for a section that needs its own noun. */
  label?: string;
  /** Open on mount. Nothing is remembered between pages or visits. */
  defaultOpen?: boolean;
  unmountClosed?: boolean;
  className?: string;
  contentClassName?: string;
}

/** The panel's one control for hiding technical options from everyday work. */
export function AdvancedSettings({
  children,
  label,
  defaultOpen = false,
  unmountClosed = false,
  className,
  contentClassName,
}: AdvancedSettingsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const contentId = useId();

  return (
    <div data-slot="advanced-settings" className={cn('flex flex-col gap-3', className)}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={contentId}
        className="inline-flex min-h-(--control-height) w-fit max-w-full items-center gap-2 rounded-control border border-hairline-strong bg-card px-3 py-2 text-left text-label text-foreground transition-[background-color,scale] hover:bg-elevated focus-visible:outline-2 focus-visible:outline-ring active:scale-[0.985] pointer-coarse:min-h-11"
      >
        <SlidersHorizontal size={14} strokeWidth={1.8} aria-hidden="true" className="shrink-0" />
        {label ?? t(open ? 'common.advanced_hide' : 'common.advanced_show')}
        <ChevronDown
          size={14}
          strokeWidth={1.8}
          aria-hidden="true"
          className={cn('shrink-0 duration-fast transition-transform', open && 'rotate-180')}
        />
      </button>
      <div id={contentId} hidden={!open} className={cn('flex flex-col gap-4', contentClassName)}>
        {(!unmountClosed || open) && children}
      </div>
    </div>
  );
}
