import { ArrowRight, Check, ChevronRight, Clock3, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { readDraft } from '@/lib/drafts';
import { cn } from '@/lib/utils';
import { isWaiting } from '@/pages/nodes/nodeDisplay';

import type { Node } from '@/api/types';

type Props = { node: Node; writer: boolean };

function destination({ node, writer }: Props) {
  return `/nodes/${node.id}${writer && node.status === 'pending' ? '?section=settings' : ''}`;
}

export function ServerNotice({ node, writer }: Props) {
  const { t } = useTranslation();
  const waiting = isWaiting(node);
  const label = waiting
    ? node.status === 'pending'
      ? 'needs_agent'
      : 'awaiting'
    : node.status === 'offline'
      ? 'disconnected'
      : 'degraded';
  const Icon = waiting ? Clock3 : TriangleAlert;
  return (
    <Link
      to={destination({ node, writer })}
      className={cn(
        'my-2 flex items-center gap-3 rounded-control px-3 py-2.5 text-label transition-colors',
        !waiting && node.status === 'offline' ? 'bg-err/10 text-err hover:bg-err/15' : 'bg-warn/10 text-warn hover:bg-warn/15',
      )}
    >
      <Icon className="size-[18px] shrink-0" />
      <span className="min-w-0 flex-1">
        <strong className="block truncate font-medium">{t(`refresh.${label}`, { name: node.name })}</strong>
        <span className="mt-0.5 block text-micro">
          {t(!writer ? 'monitoring.open_node' : node.status === 'pending' ? 'refresh.continue' : 'refresh.check')}
        </span>
      </span>
      <ChevronRight size={16} />
    </Link>
  );
}

export function ConnectionGuide({ node, writer }: Props) {
  const { t } = useTranslation();
  const [draft] = useState(() => writer && !!readDraft('user-create'));
  const registered = node.status !== 'pending';
  return (
    <section className="grid gap-4 xl:grid-cols-[minmax(0,1.85fr)_minmax(300px,1fr)]">
      <div className="rounded-surface border border-hairline bg-card p-5 sm:p-6">
        <p className="text-label font-medium text-brand-ink">{t('refresh.first')}</p>
        <h2 className="mt-3 text-xl font-semibold wrap-anywhere">{t('refresh.connect', { name: node.name })}</h2>
        <p className="mt-2 border-b border-hairline pb-4 text-body text-mute">
          {t(registered ? 'refresh.waiting_hint' : writer ? 'refresh.install_hint' : 'refresh.ask_admin')}
        </p>
        <ol className="mt-5 space-y-5">
          {['added', 'install', 'verify'].map((key, i) => {
            const done = i === 0 || (i === 1 && registered);
            const current = i === (registered ? 2 : 1);
            return (
              <li key={key} aria-current={current ? 'step' : undefined} className="flex gap-3">
                <span
                  className={cn(
                    'grid size-8 shrink-0 place-items-center rounded-full text-body font-semibold',
                    done ? 'bg-ok/10 text-ok' : current ? 'bg-primary text-primary-foreground' : 'bg-elevated text-mute',
                  )}
                >
                  {done ? <Check size={16} aria-label={t('refresh.done')} /> : i + 1}
                </span>
                <div className="min-w-0 pt-1.5">
                  <h3 className={cn('text-body font-medium', !current && !done && 'text-mute')}>{t(`refresh.step_${key}`)}</h3>
                  <p className="mt-1 text-label wrap-anywhere text-mute">
                    {i === 1 && registered ? t('refresh.registered') : t(`refresh.hint_${key}`, { name: node.name })}
                  </p>
                  {current && (
                    <Button className="mt-3" nativeButton={false} render={<Link to={destination({ node, writer })} />}>
                      {t(!writer ? 'monitoring.open_node' : registered ? 'refresh.check' : 'refresh.continue')}
                      <ArrowRight />
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="flex flex-col gap-3 rounded-surface border border-hairline bg-card p-5 sm:p-6">
        <Link to={`/nodes/${node.id}`} className="truncate font-semibold hover:text-brand-ink">
          {node.name}
        </Link>
        <p className="-mt-2 truncate border-b border-hairline pb-4 text-label text-mute">{node.hostname}</p>
        <span className="flex items-center gap-2 text-body text-warn">
          <Clock3 size={16} />
          {t('refresh.waiting')}
        </span>
        <p className="text-body text-mute">{t('refresh.no_samples')}</p>
        {writer && (
          <div className="mt-auto border-t border-hairline pt-4">
            <p className="mb-3 text-body text-mute">{t('refresh.prepare_hint')}</p>
            <Button nativeButton={false} render={<Link to="/users?create=1" />} variant="outline">
              {t(draft ? 'refresh.resume' : 'refresh.prepare')}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
