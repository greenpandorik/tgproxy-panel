import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';
import { isWaiting } from './nodeDisplay';

import type { ReportIntervals } from '@/api/dashboard';
import type { Node } from '@/api/types';

export function ServerStatus({ node }: { node: Node }) {
  const { t } = useTranslation();
  const status = isWaiting(node) ? 'pending' : node.status;
  const text =
    status === 'pending' ? t(node.status === 'pending' ? 'refresh.pending' : 'refresh.first_report') : t(`common.${status}`);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-label font-medium',
        status === 'online' ? 'text-ok' : status === 'offline' ? 'text-err' : 'text-warn',
      )}
    >
      <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
      {text}
    </span>
  );
}

/** Each stripe means at least one sample was saved, never a promise of uptime. */
export function ReportingStrip({ buckets }: { buckets?: ReportIntervals }) {
  const { t } = useTranslation();
  if (buckets === 'loading' || buckets === 'unavailable') {
    return (
      <span className="text-label text-mute">{t(buckets === 'loading' ? 'common.state.loading' : 'refresh.history_failed')}</span>
    );
  }
  if (!buckets?.length) return <span className="text-label text-mute">{t('refresh.no_history')}</span>;
  const covered = new Set(buckets);
  const label = t('refresh.coverage', { intervals: covered.size });
  return (
    <span role="img" aria-label={label} title={label} className="flex h-[18px] w-full min-w-24 max-w-48 items-stretch gap-px">
      {Array.from({ length: 48 }, (_, i) => (
        <span key={i} className={cn('flex-1 rounded-[1px]', covered.has(i) ? 'bg-brand-accent' : 'bg-hairline-strong')} />
      ))}
    </span>
  );
}
