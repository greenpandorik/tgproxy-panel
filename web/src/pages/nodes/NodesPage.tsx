import { ArrowDown, ArrowUp, ArrowUpDown, Plus, RefreshCw, Search } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';

import { useFleetRollouts, useNodes } from '@/api/nodes';
import { useUpdateStatus } from '@/api/updates';
import { useAuth } from '@/auth/AuthProvider';
import { DataTableSkeleton } from '@/components/common/DataTable';
import { ErrorState } from '@/components/common/ErrorState';
import { NoServers } from './NoServers';
import { PageHeader } from '@/components/common/PageHeader';
import { Panel } from '@/components/common/Panel';
import { RowChevron } from '@/components/common/RowChevron';
import { ServerOrderList } from '@/components/common/ServerOrder';
import { DragHandle } from '@/components/common/Sortable';
import { useSortableItem } from '@/components/common/sortableItem';
import { reportingFor, useDashboardTrends, type ReportIntervals } from '@/api/dashboard';
import { Input } from '@/components/ui/input';
import { ServerStatus, ReportingStrip } from './ServerStatus';
import { isWaiting } from './nodeDisplay';
import { Button } from '@/components/ui/button';
import { ENTER_CLASS } from '@/components/ui/motion';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { HelpButton } from '@/help';
import { formatCompactAge } from '@/lib/format';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { cn } from '@/lib/utils';

import { CreateNodeDialog } from './CreateNodeDialog';
import { FleetRolloutStatus, FleetUpdateDialog } from './FleetUpdates';
import { InstallCommandDialog } from './InstallCommandDialog';
import { NodePeople } from './NodePeople';
import { NodeVersions } from './NodeVersions';
import { SORT_KEYS, formatSort, nextSort, parseSort, sortNodes } from './nodeSort';

import type { NodeSort, SortKey } from './nodeSort';
import { DASH, LOAD_TONE_CLASS, loadTone, nodeLoad, nodeStatus } from './nodeDisplay';

import type { MouseEvent, ReactNode } from 'react';
import type { CreateNodeResult, Node } from '@/api/types';

function LoadBar({ percent }: { percent: number | undefined }) {
  if (percent === undefined) return <span className="mono text-mono text-dim">{DASH}</span>;
  const tone = loadTone(percent);
  const classes = LOAD_TONE_CLASS[tone];
  return (
    <div className="w-14" data-testid="load-bar" data-tone={tone}>
      <span className={cn('mono block text-mono', classes.text)}>{Math.round(percent)}%</span>
      <div className="mt-1 h-[3px] w-full overflow-hidden rounded-pill bg-hairline">
        <div className={cn('h-full', classes.bar)} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

/** The same figure as text only, for the narrow layout where a rule per field would be noise. */
function LoadText({ percent }: { percent: number | undefined }) {
  if (percent === undefined) return <span className="mono text-dim">{DASH}</span>;
  return <span className={cn('mono', LOAD_TONE_CLASS[loadTone(percent)].text)}>{Math.round(percent)}%</span>;
}

function useHeartbeat(node: Node) {
  const { t, i18n } = useTranslation();
  const age = formatCompactAge(node.last_seen_at, i18n.language);
  return {
    offline: nodeStatus(node) === 'offline',
    text: age ? t('common.ago', { value: age }) : t('nodes.last_seen_never'),
  };
}

/** Anything inside a row that handles its own click, so opening the server does not fire too. */
const interactiveSelector = 'a, button, [role="checkbox"]';

function useOpenNode(node: Node) {
  const navigate = useNavigate();
  return (e: MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest(interactiveSelector)) return;
    navigate(`/nodes/${node.id}`);
  };
}

function NameCell({ node }: { node: Node }) {
  return (
    <>
      <Link
        to={`/nodes/${node.id}`}
        className="flex w-fit max-w-full items-center gap-2 font-medium text-foreground outline-none"
      >
        <span className="truncate">{node.name}</span>
      </Link>
      <span className="mono block truncate text-mono text-mute">{node.hostname}</span>
    </>
  );
}

interface Versions {
  pinnedTelemt?: string;
  panelVersion?: string;
}

function NodeTableRow({
  node,
  writer,
  versions,
  buckets,
}: {
  node: Node;
  writer: boolean;
  versions: Versions;
  buckets: ReportIntervals;
}) {
  const { t } = useTranslation();
  const { setNode, style, dragging, handle } = useSortableItem(node.id, !writer);
  const { activator, attributes, listeners } = handle;
  const heartbeat = useHeartbeat(node);
  const load = isWaiting(node) ? undefined : nodeLoad(node);
  const open = useOpenNode(node);

  return (
    <TableRow interactive ref={setNode} style={style} onClick={open} className={cn(dragging && 'bg-elevated shadow-popover')}>
      {writer && (
        <TableCell className="w-0 pr-0">
          <DragHandle
            activator={activator}
            attributes={attributes}
            listeners={listeners}
            label={t('nodes.reorder_handle', { name: node.name })}
          />
        </TableCell>
      )}
      <TableCell className="max-w-72">
        <NameCell node={node} />
      </TableCell>
      <TableCell>
        <ServerStatus node={node} />
      </TableCell>
      <TableCell>{isWaiting(node) || heartbeat.offline ? DASH : <NodePeople node={node} />}</TableCell>
      <TableCell>
        <LoadBar percent={load?.cpu} />
      </TableCell>
      <TableCell>
        <LoadBar percent={load?.mem} />
      </TableCell>
      <TableCell>{isWaiting(node) ? DASH : <NodeVersions node={node} {...versions} />}</TableCell>
      <TableCell className="min-w-32">
        <ReportingStrip buckets={buckets} />
      </TableCell>
      <TableCell className={cn('mono text-right text-mono', heartbeat.offline ? 'text-err' : 'text-mute')}>
        {heartbeat.text}
      </TableCell>
      <TableCell className="w-0 text-right">
        <Link
          aria-label={t('refresh.open_check', { name: node.name })}
          className="inline-flex min-h-9 min-w-8 items-center justify-center rounded-control hover:bg-elevated"
          to={`/nodes/${node.id}`}
        >
          <RowChevron />
        </Link>
      </TableCell>
    </TableRow>
  );
}

const SORT_LABEL: Record<SortKey, string> = {
  name: 'nodes.column_name',
  people: 'common.people_online',
  cpu: 'nodes.load_cpu',
  ram: 'nodes.load_ram',
  versions: 'nodes.column_versions',
  seen: 'nodes.column_heartbeat',
};

function SortHead({
  column,
  sort,
  onSort,
  className,
}: {
  column: SortKey;
  sort: NodeSort | null;
  onSort: (next: NodeSort | null) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const active = sort?.key === column ? sort.dir : null;
  const Icon = active === 'asc' ? ArrowUp : active === 'desc' ? ArrowDown : ArrowUpDown;
  return (
    <TableHead className={className} aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : 'none'}>
      <button
        type="button"
        onClick={() => onSort(nextSort(sort, column))}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-control uppercase transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          active && 'text-foreground',
        )}
      >
        {t(SORT_LABEL[column])}
        <Icon size={13} strokeWidth={2} aria-hidden="true" className={active ? '' : 'opacity-40'} />
      </button>
    </TableHead>
  );
}

/** Label above value, for the narrow layout where there is no column header to carry the name. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="micro truncate text-mute">{label}</dt>
      <dd className="mt-1 min-w-0 text-mono">{children}</dd>
    </div>
  );
}

function NodeCard({ node, writer, buckets }: { node: Node; writer: boolean; buckets: ReportIntervals }) {
  const { t } = useTranslation();
  const { setNode, style, dragging, handle } = useSortableItem(node.id, !writer);
  const { activator, attributes, listeners } = handle;
  const heartbeat = useHeartbeat(node);
  const load = isWaiting(node) ? undefined : nodeLoad(node);
  const open = useOpenNode(node);

  return (
    <li
      ref={setNode}
      style={style}
      onClick={open}
      className={cn(
        'group/row cursor-pointer px-4 py-3 transition-colors hover:bg-elevated focus-within:bg-elevated',
        dragging && 'bg-elevated shadow-popover',
      )}
    >
      <div className="flex items-start gap-2">
        {writer && (
          <DragHandle
            activator={activator}
            attributes={attributes}
            listeners={listeners}
            label={t('nodes.reorder_handle', { name: node.name })}
            className="-my-1 -ml-2"
          />
        )}
        <div className="min-w-0 flex-1">
          <NameCell node={node} />
        </div>
        <ServerStatus node={node} />
        <RowChevron className="mt-1" />
      </div>
      {!isWaiting(node) && (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2">
          <Field label={t('common.people_online')}>
            <NodePeople node={node} />
          </Field>
          <Field label={t('nodes.column_heartbeat')}>
            <span className={cn('mono', heartbeat.offline ? 'text-err' : 'text-mute')}>{heartbeat.text}</span>
          </Field>
          {load && (
            <>
              <Field label={t('nodes.load_cpu')}>
                <LoadText percent={load?.cpu} />
              </Field>
              <Field label={t('nodes.load_ram')}>
                <LoadText percent={load?.mem} />
              </Field>
            </>
          )}
          <div className="col-span-2 flex items-center justify-between gap-3">
            <dt className="shrink-0 text-label text-mute">{t('refresh.history')}</dt>
            <dd className="flex flex-1 justify-end">
              <ReportingStrip buckets={buckets} />
            </dd>
          </div>
        </dl>
      )}
    </li>
  );
}

interface InstallResult {
  command: string;
  expires_at: string;
  nodeId: string;
}

// The fleet, in the order every list in the panel follows.
export function NodesPage() {
  const { t, i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const sort = parseSort(params.get('sort'));
  const setSort = (next: NodeSort | null) => {
    const p = new URLSearchParams(params);
    const v = formatSort(next);
    if (v) p.set('sort', v);
    else p.delete('sort');
    setParams(p, { replace: true });
  };
  const { isWriter } = useAuth();
  const { data, isLoading, isError, refetch } = useNodes();
  const rollouts = useFleetRollouts();
  const updateStatus = useUpdateStatus();
  const narrow = useMediaQuery('(max-width: 767.98px)');

  const createOpen = isWriter && params.get('create') === '1';
  const setCreateOpen = (open: boolean) => {
    const next = new URLSearchParams(params);
    if (open) next.set('create', '1');
    else next.delete('create');
    setParams(next, { replace: true });
  };
  const [updateOpen, setUpdateOpen] = useState(false);
  const [installResult, setInstallResult] = useState<InstallResult | null>(null);

  const nodes = data?.items ?? [];
  const reporting = reportingFor(useDashboardTrends());
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const needle = query.trim().toLowerCase();
  const searched = nodes.filter((node) => [node.name, node.hostname].some((value) => value.toLowerCase().includes(needle)));
  const matches = (node: Node, value: string) => value === 'all' || value === (isWaiting(node) ? 'pending' : node.status);
  const shown = sortNodes(
    searched.filter((node) => matches(node, status)),
    sort,
    i18n.language,
  );
  const canReorder = isWriter && !sort && !needle && status === 'all';
  const filters = ['all', 'online', 'degraded', 'offline', 'pending'].map((value) => ({
    value,
    label: t(value === 'all' ? 'refresh.all' : value === 'pending' ? 'refresh.awaiting_short' : `common.${value}`),
    count: searched.filter((n) => matches(n, value)).length,
  }));
  const versions: Versions = { pinnedTelemt: rollouts.data?.version, panelVersion: updateStatus.data?.current };
  const telemt = nodes.some((n) => n.engine === 'telemt');
  const latest = rollouts.data?.items[0];
  const shownRollout = latest && (latest.status === 'running' || latest.status === 'failed') ? latest : undefined;

  const handleCreated = (result: CreateNodeResult) => {
    setInstallResult({ command: result.install_command, expires_at: result.expires_at, nodeId: result.node.id });
  };

  const addButton = isWriter && (
    <Button className="server-add" aria-label={t('nodes.add')} type="button" onClick={() => setCreateOpen(true)}>
      <Plus />
      <span className="sm:hidden">{t('refresh.add')}</span>
      <span className="hidden sm:inline">{t('nodes.add')}</span>
    </Button>
  );

  return (
    <>
      <div className="space-y-5">
        <PageHeader
          title={t('nodes.title')}
          count={data?.items?.length}
          actions={
            <>
              <HelpButton topic="nodes.list" />
              {isWriter && telemt && (
                <Button
                  type="button"
                  variant="outline"
                  aria-label={t('nodes.fleet_open')}
                  className="max-sm:w-10 max-sm:px-0"
                  onClick={() => setUpdateOpen(true)}
                >
                  <RefreshCw />
                  <span className="hidden sm:inline">{t('nodes.fleet_open')}</span>
                </Button>
              )}
              {nodes.length > 0 && addButton}
            </>
          }
        />

        {shownRollout && <FleetRolloutStatus rollout={shownRollout} nodes={nodes} writer={isWriter} />}
        {isLoading ? (
          <DataTableSkeleton columns={isWriter ? 7 : 6} rows={4} />
        ) : isError && !data ? (
          <ErrorState message={t('common.error_generic')} retryLabel={t('common.refresh')} onRetry={() => void refetch()} />
        ) : nodes.length === 0 ? (
          <NoServers onAdd={() => setCreateOpen(true)} />
        ) : (
          <ServerOrderList servers={nodes}>
            <div className="flex flex-wrap items-center gap-3">
              <label className="relative min-w-44 flex-1">
                <Search size={16} aria-hidden className="absolute top-1/2 left-3 -translate-y-1/2 text-mute" />
                <Input
                  type="search"
                  value={query}
                  className="pl-9"
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label={t('refresh.server_search')}
                  placeholder={t('refresh.server_search')}
                />
              </label>
              <Select value={status} onValueChange={(v) => setStatus(v || 'all')}>
                <SelectTrigger aria-label={t('refresh.status')} className="min-w-36">
                  <SelectValue>{(v: string) => filters.find((f) => f.value === v)?.label}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {filters.map((f) => (
                    <SelectItem key={f.value} value={f.value}>
                      {f.label} · {f.count}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {narrow && nodes.length > 1 && (
              <div className="-mt-2 flex items-center gap-3">
                <span className="text-label text-mute">{t('nodes.sort_label')}</span>
                <Select
                  value={sort ? sort.key : 'shared'}
                  onValueChange={(v) => setSort(v && v !== 'shared' ? nextSort(null, v as SortKey) : null)}
                >
                  <SelectTrigger className="min-w-0 flex-1" aria-label={t('nodes.sort_label')}>
                    <SelectValue>
                      {(v: string) => (v === 'shared' ? t('nodes.sort_shared') : t(SORT_LABEL[v as SortKey]))}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="shared">{t('nodes.sort_shared')}</SelectItem>
                    {SORT_KEYS.map((k) => (
                      <SelectItem key={k} value={k}>
                        {t(SORT_LABEL[k])}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {sort ? (
              <p className="-mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-mute">
                {t('nodes.sorted_hint', { column: t(SORT_LABEL[sort.key]) })}
                <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => setSort(null)}>
                  {t('nodes.sort_reset')}
                </Button>
              </p>
            ) : (
              canReorder &&
              nodes.length > 1 && (
                <p className="-mt-2 hidden text-label text-mute md:block">
                  {t(narrow ? 'nodes.reorder_hint_cards' : 'nodes.reorder_hint_rows')}
                </p>
              )
            )}
            <Panel className={ENTER_CLASS}>
              {!shown.length ? (
                <div className="flex flex-wrap items-center justify-center gap-2 p-6 text-body text-mute">
                  {t('refresh.no_results')}
                  <Button
                    variant="link"
                    onClick={() => {
                      setStatus('all');
                      setQuery('');
                    }}
                  >
                    {t('refresh.reset')}
                  </Button>
                </div>
              ) : narrow ? (
                <ul className="divide-y divide-hairline">
                  {shown.map((node) => (
                    <NodeCard key={node.id} node={node} writer={canReorder} buckets={reporting(node.id)} />
                  ))}
                </ul>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      {canReorder && (
                        <TableHead className="w-0">
                          <span className="sr-only">{t('nodes.column_order')}</span>
                        </TableHead>
                      )}
                      <SortHead column="name" sort={sort} onSort={setSort} />
                      <TableHead>{t('refresh.status')}</TableHead>
                      <SortHead column="people" sort={sort} onSort={setSort} />
                      <SortHead column="cpu" sort={sort} onSort={setSort} />
                      <SortHead column="ram" sort={sort} onSort={setSort} />
                      <SortHead column="versions" sort={sort} onSort={setSort} />
                      <TableHead>{t('refresh.history')}</TableHead>
                      <SortHead column="seen" sort={sort} onSort={setSort} className="text-right" />
                      <TableHead className="w-0" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((node) => (
                      <NodeTableRow
                        key={node.id}
                        node={node}
                        writer={canReorder}
                        buckets={reporting(node.id)}
                        versions={versions}
                      />
                    ))}
                  </TableBody>
                </Table>
              )}
            </Panel>
            {shown.length > 0 && <p className="-mt-2 text-label text-mute">{t('refresh.coverage_help')}</p>}
          </ServerOrderList>
        )}
      </div>

      {isWriter && <CreateNodeDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={handleCreated} />}
      {isWriter && telemt && <FleetUpdateDialog open={updateOpen} onOpenChange={setUpdateOpen} nodes={nodes} />}

      {installResult && (
        <InstallCommandDialog
          open={!!installResult}
          onOpenChange={(open) => !open && setInstallResult(null)}
          nodeId={installResult.nodeId}
          command={installResult.command}
          expiresAt={installResult.expires_at}
          regenerated={false}
        />
      )}
    </>
  );
}
