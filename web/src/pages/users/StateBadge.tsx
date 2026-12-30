import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import type { KeyState } from '@/api/types';

const STATE_DOT: Record<KeyState, string> = {
  active: 'bg-online',
  pending: 'bg-pending',
  disabled: 'bg-dim',
  expired: 'bg-err',
  revoked: 'bg-offline',
};

const STATE_TEXT: Record<KeyState, string> = {
  active: 'text-ok',
  pending: 'text-warn',
  disabled: 'text-mute',
  expired: 'text-err',
  revoked: 'text-err',
};

export function StateBadge({ state, className }: { state: KeyState; className?: string }) {
  const { t } = useTranslation();
  return (
    <span className={cn('inline-flex items-center gap-2 text-label whitespace-nowrap', STATE_TEXT[state], className)}>
      <span className={cn('inline-flex size-[7px] shrink-0 rounded-pill', STATE_DOT[state])} aria-hidden="true" />
      <span>{t(`users.state_${state}`)}</span>
    </span>
  );
}
