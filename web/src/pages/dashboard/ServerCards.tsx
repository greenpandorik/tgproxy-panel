import { ChevronRight, Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { isMetricPresent } from '@/components/common/metric';
import { ServerOrderList } from '@/components/common/ServerOrder';
import { DragHandle } from '@/components/common/Sortable';
import { useSortableItem } from '@/components/common/sortableItem';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { DC_TONE_TEXT, dcTone, nodeDcLatency } from '@/pages/nodes/dcDisplay';
import { DASH } from '@/pages/nodes/nodeDisplay';
import { ReportingStrip, ServerStatus } from '@/pages/nodes/ServerStatus';

import type { ReportIntervals } from '@/api/dashboard';
import type { Node } from '@/api/types';

const row =
  'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-4 sm:px-6 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_0.68fr_1fr_minmax(100px,1.3fr)_16px]';

function ServerRow({ node, writer, buckets }: { node: Node; writer: boolean; buckets: ReportIntervals }) {
  const { t, i18n } = useTranslation();
  const { setNode, style, dragging, handle } = useSortableItem(node.id, !writer);
  const { activator, attributes, listeners } = handle;
  const active = node.status === 'online' || node.status === 'degraded';
  const latency = active ? nodeDcLatency(node) : undefined;
  return (
    <li
      ref={setNode}
      style={style}
      className={cn(
        row,
        'group relative min-h-16 py-2.5 text-body transition-colors hover:bg-elevated/50 focus-within:bg-elevated',
        dragging && 'z-10 bg-elevated shadow-popover',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {writer ? (
          <DragHandle
            activator={activator}
            attributes={attributes}
            listeners={listeners}
            label={t('nodes.reorder_handle', { name: node.name })}
            className="relative z-10 -ml-2"
          />
        ) : (
          <Server className="size-[18px] shrink-0 text-mute" strokeWidth={1.6} aria-hidden />
        )}
        <div className="min-w-0">
          <Link
            to={`/nodes/${node.id}`}
            className="block truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          >
            {node.name}
          </Link>
          <span className="mt-0.5 block truncate text-label text-mute">{node.hostname}</span>
        </div>
      </div>
      <ServerStatus node={node} />
      <span className="hidden tabular-nums md:block">
        {active && isMetricPresent(node.people_online) ? formatNumber(node.people_online, i18n.language) : DASH}
      </span>
      <span className={cn('hidden tabular-nums md:block', latency !== undefined && DC_TONE_TEXT[dcTone(latency)])}>
        {latency === undefined ? DASH : `${Math.round(latency)} ${t('common.ms')}`}
      </span>
      <div className="hidden md:block">
        <ReportingStrip buckets={buckets} />
      </div>
      <ChevronRight className="hidden size-4 text-mute group-hover:text-brand-ink md:block" aria-hidden />
    </li>
  );
}

export function ServerCards({
  nodes,
  writer,
  reporting,
}: {
  nodes: Node[];
  writer: boolean;
  reporting: (nodeId: string) => ReportIntervals;
}) {
  const { t } = useTranslation();
  return (
    <ServerOrderList servers={nodes}>
      <div className={cn(row, 'hidden border-y border-hairline bg-background/30 py-2.5 text-label text-mute md:grid')}>
        <span>{t('nodes.column_name')}</span>
        <span>{t('refresh.status')}</span>
        <span>{t('refresh.online')}</span>
        <span>{t('refresh.telegram')}</span>
        <span title={t('refresh.coverage_help')}>{t('refresh.history')}</span>
      </div>
      <ul className="divide-y divide-hairline">
        {nodes.map((node) => (
          <ServerRow key={node.id} node={node} writer={writer && nodes.length > 1} buckets={reporting(node.id)} />
        ))}
      </ul>
    </ServerOrderList>
  );
}
