import {
  Bell,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  History,
  KeyRound,
  ListFilter,
  LogIn,
  Palette,
  PanelsTopLeft,
  Search,
  Server,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAudit } from '@/api/audit';
import { useNodes } from '@/api/nodes';
import { DataTableSkeleton } from '@/components/common/DataTable';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { PageHeader } from '@/components/common/PageHeader';
import { Panel } from '@/components/common/Panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ENTER_CLASS } from '@/components/ui/motion';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { HelpButton } from '@/help';
import { ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

import type { AuditEntry, AuditFilters } from '@/api/types';

const PER_PAGE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONS = {
  'auth.': { label: 'audit.action_auth', icon: LogIn },
  'admin.': { label: 'audit.action_admin', icon: Users },
  'node.': { label: 'audit.action_node', icon: Server },
  'key.': { label: 'audit.action_key', icon: KeyRound },
  'site_template.': { label: 'audit.action_site_template', icon: PanelsTopLeft },
  'branding.': { label: 'audit.action_branding', icon: Palette },
  'settings.': { label: 'audit.action_settings', icon: Settings },
  'alert.': { label: 'audit.action_alert', icon: Bell },
} as const;
type Action = keyof typeof ACTIONS | 'all';
type Result = NonNullable<AuditFilters['result']> | 'all';
const RESULTS = {
  all: 'adminRefresh.audit.all',
  success: 'adminRefresh.audit.successful',
  error: 'adminRefresh.audit.errors',
} as const;

function actionKey(action: string): string {
  if (action.startsWith('key.bulk_')) return 'key_bulk';
  if (action.startsWith('node.web_') && action !== 'node.web_policy') return 'node_web';
  return action.replace(/\./g, '_');
}

// Use the same local calendar as the date filters, including on days where the clocks change.
function groupByDay(entries: AuditEntry[]) {
  const groups = new Map<string, AuditEntry[]>();
  for (const entry of entries) {
    const key = new Date(entry.created_at).toDateString();
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return groups;
}

function DayHeading({ at }: { at: string }) {
  const { t, i18n } = useTranslation();
  const day = new Date(at);
  if (Number.isNaN(day.getTime())) return <h2 className="text-label text-mute">{t('common.not_available')}</h2>;
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const label =
    day.toDateString() === today.toDateString()
      ? t('adminRefresh.today')
      : day.toDateString() === yesterday.toDateString()
        ? t('adminRefresh.yesterday')
        : '';
  const date = day.toLocaleDateString(i18n.language, {
    day: 'numeric',
    month: 'long',
    year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });
  return <h2 className="text-label font-medium text-mute">{label ? `${label}, ${date}` : date}</h2>;
}

function ResultLabel({ result = 'unknown' }: Pick<AuditEntry, 'result'>) {
  const { t } = useTranslation();
  const Icon = result === 'success' ? CircleCheck : CircleHelp;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-2 text-label md:w-28',
        result === 'success' ? 'text-ok' : result === 'error' ? 'text-err' : 'text-mute',
      )}
    >
      {result !== 'error' && <Icon aria-hidden="true" className="size-4 md:hidden" />}
      <span
        aria-hidden="true"
        className={cn('size-1.5 rounded-pill bg-current', result !== 'error' && 'hidden md:inline-block')}
      />
      <span className={cn(result !== 'error' && 'max-md:sr-only')}>{t(`adminRefresh.audit.${result}`)}</span>
    </span>
  );
}

function EntryRow({ entry, nodeName }: { entry: AuditEntry; nodeName?: string }) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const at = new Date(entry.created_at);
  const action = `audit.act.${actionKey(entry.action)}`;
  const targetKey = `audit.target.${entry.target_type}`;
  const targetType = i18n.exists(targetKey) ? t(targetKey) : entry.target_type;
  const meta = entry.meta && typeof entry.meta === 'object' ? (entry.meta as Record<string, unknown>) : {};
  const name = nodeName ?? meta.label ?? meta.name ?? meta.username ?? meta.hostname;
  const target =
    typeof name === 'string' && name
      ? name
      : [targetType, UUID.test(entry.target_id) ? entry.target_id.slice(0, 8) : entry.target_id].filter(Boolean).join(' ');
  const actor = entry.username || t(entry.action === 'auth.login_failed' ? 'common.not_available' : 'audit.system_user');
  const Icon = ACTIONS[`${entry.action.split('.')[0]}.` as keyof typeof ACTIONS]?.icon ?? History;
  const detailId = `audit-detail-${entry.id}`;
  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? detailId : undefined}
        onClick={() => setExpanded(!expanded)}
        className="flex min-h-18 w-full items-center gap-2 px-3 py-3 text-left outline-none transition-colors hover:bg-elevated focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:gap-4 md:px-(--panel-x)"
      >
        <time
          dateTime={entry.created_at}
          title={formatDateTime(at, i18n.language)}
          className="shrink-0 text-micro text-mute tabular-nums md:text-label"
        >
          {Number.isNaN(at.getTime())
            ? '—'
            : at.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
        </time>
        <span
          className={cn(
            'hidden size-9 shrink-0 items-center justify-center rounded-control md:inline-flex',
            entry.result === 'error' ? 'bg-warn/10 text-warn' : 'bg-elevated text-mute',
          )}
        >
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block text-label font-medium wrap-anywhere md:text-body" title={entry.action}>
            {i18n.exists(action) ? t(action) : entry.action}
          </span>
          <span className="block truncate text-micro text-mute md:text-label">
            {target}
            <span className="md:hidden">
              {target ? ' · ' : ''}
              {actor}
            </span>
          </span>
        </span>
        <span className="hidden min-w-0 items-center gap-2 text-body md:flex md:w-1/5">
          <span
            aria-hidden="true"
            className={cn(
              'grid size-8 shrink-0 place-items-center rounded-pill text-label font-semibold',
              entry.username ? 'bg-primary/12 text-brand-ink' : 'bg-elevated text-mute',
            )}
          >
            {Array.from(actor)[0]?.toLocaleUpperCase(i18n.language)}
          </span>
          <span className="truncate">{actor}</span>
        </span>
        <ResultLabel result={entry.result} />
        <ChevronRight
          className={cn('size-4 shrink-0 text-mute transition-transform', expanded && 'rotate-90')}
          aria-hidden="true"
        />
      </button>
      {expanded && (
        <div id={detailId} className="space-y-3 border-t border-hairline bg-background/40 px-(--panel-x) py-4">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-label wrap-anywhere [&_dt]:text-mute">
            <dt>{t('audit.column_time')}</dt>
            <dd>{formatDateTime(at, i18n.language)}</dd>
            <dt>{t('audit.column_action')}</dt>
            <dd className="mono">{entry.action}</dd>
            <dt>{t('audit.column_user')}</dt>
            <dd>{actor}</dd>
            <dt>{t('adminRefresh.audit.result')}</dt>
            <dd>{t(`adminRefresh.audit.${entry.result ?? 'unknown'}`)}</dd>
            {entry.ip && (
              <>
                <dt>{t('adminRefresh.audit.ip')}</dt>
                <dd className="mono">{entry.ip}</dd>
              </>
            )}
            {(entry.target_type || entry.target_id) && (
              <>
                <dt>{t('audit.column_target')}</dt>
                <dd>
                  {targetType} {entry.target_id}
                </dd>
              </>
            )}
          </dl>
          {entry.meta != null && (
            <pre className="mono max-h-72 overflow-auto rounded-control bg-background p-3 text-mono whitespace-pre-wrap wrap-anywhere">
              {JSON.stringify(entry.meta, null, 2)}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

export function AuditPage() {
  const { t } = useTranslation();
  const nodesQuery = useNodes();
  const names = useMemo(() => new Map((nodesQuery.data?.items ?? []).map((n) => [n.id, n.name])), [nodesQuery.data]);
  const [action, setAction] = useState<Action>('all');
  const [result, setResult] = useState<Result>('all');
  const [more, setMore] = useState(false);
  const [userInput, setUserInput] = useState('');
  const [user, setUser] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (userInput.trim() === user) return;
    const timer = window.setTimeout(() => {
      setUser(userInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [userInput, user]);

  const extraFilters = [action !== 'all', !!from, !!to].filter(Boolean).length;
  const filtered = extraFilters > 0 || result !== 'all' || userInput.trim() !== '';
  const resetFilters = () => {
    setAction('all');
    setResult('all');
    setUserInput('');
    setUser('');
    setFrom('');
    setTo('');
    setPage(1);
  };

  const auditQuery = useAudit({
    page,
    per_page: PER_PAGE,
    action: action === 'all' ? undefined : action,
    result: result === 'all' ? undefined : result,
    user: user || undefined,
    from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
    to: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
  });
  const items = auditQuery.data?.items ?? [];
  const total = auditQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));

  return (
    <>
      <PageHeader title={t('audit.title')} actions={<HelpButton topic="audit" />} />

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 sm:max-w-82">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-mute"
              aria-hidden="true"
            />
            <Input
              value={userInput}
              onChange={(e) => setUserInput(e.target.value)}
              placeholder={t('audit.filter_user_placeholder')}
              className="h-10 pl-10"
              aria-label={t('audit.filter_user_placeholder')}
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t('users.filters')}
            aria-expanded={more}
            onClick={() => setMore(!more)}
          >
            <ListFilter />
            {extraFilters > 0 && <span className="text-label">{extraFilters}</span>}
          </Button>
          {filtered && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={resetFilters}
              aria-label={t('audit.filters_reset')}
              title={t('audit.filters_reset')}
            >
              <X />
            </Button>
          )}
          <div
            role="group"
            aria-label={t('adminRefresh.audit.result')}
            className="flex w-full flex-wrap gap-1 sm:ml-auto sm:w-auto"
          >
            {(Object.keys(RESULTS) as Result[]).map((value) => (
              <Button
                key={value}
                type="button"
                variant="ghost"
                aria-pressed={result === value}
                className="min-h-9 px-2.5 text-label aria-pressed:bg-primary/15 aria-pressed:text-brand-ink md:px-3 md:text-body"
                onClick={() => {
                  setResult(value);
                  setPage(1);
                }}
              >
                {t(RESULTS[value])}
              </Button>
            ))}
          </div>
        </div>
        {more && (
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={action}
              onValueChange={(v) => {
                setAction((v ?? 'all') as Action);
                setPage(1);
              }}
            >
              <SelectTrigger className="w-full sm:w-48" aria-label={t('audit.column_action')}>
                <SelectValue>
                  {(v: Action) => t(v === 'all' ? 'audit.filter_action_all' : (ACTIONS[v]?.label ?? 'audit.filter_action_all'))}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('audit.filter_action_all')}</SelectItem>
                {Object.entries(ACTIONS).map(([prefix, option]) => (
                  <SelectItem key={prefix} value={prefix}>
                    {t(option.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex min-w-0 items-center gap-2">
              <Input
                type="date"
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setPage(1);
                }}
                aria-label={t('audit.filter_from')}
                className="mono min-w-0 text-mono sm:w-40"
              />
              <span className="text-label text-mute">{t('audit.filter_date_to')}</span>
              <Input
                type="date"
                value={to}
                onChange={(e) => {
                  setTo(e.target.value);
                  setPage(1);
                }}
                aria-label={t('audit.filter_to')}
                className="mono min-w-0 text-mono sm:w-40"
              />
            </div>
          </div>
        )}
      </div>

      {auditQuery.isLoading || auditQuery.isPlaceholderData ? (
        <DataTableSkeleton columns={5} rows={8} />
      ) : auditQuery.isError ? (
        <ErrorState
          message={auditQuery.error instanceof ApiError ? auditQuery.error.message : t('common.error_generic')}
          retryLabel={t('common.refresh')}
          onRetry={() => void auditQuery.refetch()}
        />
      ) : items.length === 0 ? (
        filtered ? (
          <EmptyState
            icon={History}
            title={t('audit.empty_filtered_title')}
            action={
              <Button type="button" variant="outline" onClick={resetFilters}>
                {t('audit.filters_reset')}
              </Button>
            }
          />
        ) : (
          <EmptyState icon={History} title={t('audit.empty_title')} description={t('audit.empty_description')} />
        )
      ) : (
        <>
          {Array.from(groupByDay(items), ([day, entries]) => (
            <div className={cn(ENTER_CLASS, 'min-w-0 space-y-3')} key={day}>
              <DayHeading at={entries[0].created_at} />
              <Panel>
                <ul className="divide-y divide-hairline">
                  {entries.map((entry) => (
                    <EntryRow
                      key={entry.id}
                      entry={entry}
                      nodeName={entry.target_type === 'node' ? names.get(entry.target_id) : undefined}
                    />
                  ))}
                </ul>
              </Panel>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="mono text-mono text-mute">{t('audit.pagination_summary', { page, totalPages, total })}</p>
            {totalPages > 1 && (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft />
                  {t('audit.pagination_prev')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  {t('audit.pagination_next')}
                  <ChevronRight />
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
