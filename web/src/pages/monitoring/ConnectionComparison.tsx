import { Check, Signal, Wifi } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CopyButton } from '@/components/common/CopyButton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { nodeDcLatency, UPSTREAM_MAX_AGE_SECS } from '@/pages/nodes/dcDisplay';

import type { Node } from '@/api/types';

type Network = 'wifi' | 'cell';
interface Sample {
  at: number;
  app: number;
  panel?: number;
  reported?: number;
}

const networks = ['wifi', 'cell'] as const;

function capture(node: Node, app: number): Sample {
  const at = Date.now();
  const reported = Date.parse(node.last_seen_at ?? '');
  const age = (at - reported) / 1000;
  const panel =
    age >= -5 && age + (node.health?.upstream_last_check_age_secs ?? 0) <= UPSTREAM_MAX_AGE_SECS
      ? nodeDcLatency(node)
      : undefined;
  return { at, app, panel, reported: panel === undefined ? undefined : reported };
}

function Readings({ node }: { node: Node }) {
  const { t, i18n } = useTranslation();
  const [values, setValues] = useState({ wifi: '', cell: '' });
  const [samples, setSamples] = useState<Partial<Record<Network, Sample>>>({});
  const { wifi, cell } = samples;
  const time = new Intl.DateTimeFormat(i18n.language, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const ms = (value?: number) => (value === undefined ? '—' : `${Number(value.toFixed(1))} ${t('common.ms')}`);
  const max = Math.max(1, ...Object.values(samples).flatMap((sample) => [sample.app, sample.panel ?? 0]));
  const gap = wifi && cell ? Math.round(Math.abs(cell.at - wifi.at) / 1000) : undefined;
  const difference = (a?: number, b?: number) => (a === undefined || b === undefined ? '—' : ms(Math.abs(a - b)));
  // Allow-list the support text. It never includes node metadata, URLs or form strings.
  const support = networks
    .flatMap((key) => {
      const sample = samples[key];
      if (!sample) return [];
      return [
        `${t(`refresh.${key}`)} · ${new Date(sample.at).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'}`,
        `${t('refresh.app_manual')} — ${ms(sample.app)}`,
        `${t('refresh.panel_label')} — ${ms(sample.panel)}${sample.reported ? ' · ' + new Date(sample.reported).toISOString().slice(11, 19) + ' UTC' : ''}`,
      ];
    })
    .join('\n');

  return (
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)]">
      <section className="min-w-0 rounded-surface border border-hairline bg-card p-4 sm:p-6">
        <h2 className="text-title">{t('refresh.compare')}</h2>
        <p className="mt-2 text-body text-mute">{t('refresh.compare_hint')}</p>
        <div className="my-5 space-y-3">
          {networks.map((key) => {
            const Icon = key === 'wifi' ? Wifi : Signal;
            const label = t(`refresh.${key}`);
            const value = Number(values[key].trim().replace(',', '.'));
            const valid = /^\d{1,5}([.,]\d{1,2})?$/.test(values[key].trim()) && value > 0;
            return (
              <form
                key={key}
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (valid) setSamples({ ...samples, [key]: capture(node, value) });
                }}
              >
                <label
                  className="flex w-24 items-center gap-1.5 text-label font-medium sm:w-28 sm:gap-2 sm:text-body"
                  htmlFor={`compare-${key}`}
                >
                  <Icon size={16} className={key === 'wifi' ? 'text-brand-ink' : 'text-violet-400'} />
                  {label}
                </label>
                <Input
                  type="text"
                  inputMode="decimal"
                  id={`compare-${key}`}
                  autoComplete="off"
                  className="min-w-16 flex-1 tabular-nums"
                  placeholder={t('common.ms')}
                  value={values[key]}
                  aria-invalid={!!values[key] && !valid}
                  onChange={(event) => {
                    setValues({ ...values, [key]: event.target.value });
                    if (samples[key]) {
                      const next = { ...samples };
                      delete next[key];
                      setSamples(next);
                    }
                  }}
                />
                <Button
                  type="submit"
                  className="max-sm:px-2 max-sm:text-label"
                  disabled={!valid}
                  variant={samples[key] ? 'outline' : 'default'}
                  aria-label={t('refresh.capture_net', { label })}
                >
                  {samples[key] && <Check className="max-sm:hidden" size={14} />}
                  {t(samples[key] ? 'refresh.again' : 'refresh.capture')}
                </Button>
                {values[key] && !valid && (
                  <p className="basis-full text-label text-destructive" role="alert">
                    {t('refresh.enter_ms')}
                  </p>
                )}
              </form>
            );
          })}
        </div>
        <table className="w-full table-fixed text-left text-label tabular-nums sm:text-body">
          <thead className="border-y border-hairline text-mute">
            <tr>
              <th className="w-[41%] py-3 font-medium">{t('refresh.route')}</th>
              {networks.map((key) => (
                <th key={key} className="py-3 pl-2 font-medium">
                  {t(`refresh.${key}`)}
                  <span className="block text-micro">{samples[key] && time.format(samples[key].at)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(['panel', 'app'] as const).map((row) => (
              <tr key={row} className="border-b border-hairline">
                <th className="py-4 pr-1 font-medium">
                  {t(row === 'panel' ? 'nodes.column_telegram' : 'refresh.in_app')}
                  <span className="mt-0.5 block text-micro font-normal text-mute">
                    {t(row === 'panel' ? 'refresh.automatic' : 'refresh.manual')}
                  </span>
                </th>
                {networks.map((key) => {
                  const v = samples[key]?.[row];
                  return (
                    <td key={key} className="py-3 pl-2 font-semibold">
                      {ms(v)}
                      {v !== undefined && (
                        <div
                          className={cn('mt-2 h-1.5 rounded-full', key === 'wifi' ? 'bg-brand-primary' : 'bg-violet-400')}
                          style={{ width: `${(100 * v) / max}%` }}
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-label text-mute" role="status">
          {gap === undefined ? t('refresh.missing') : t('refresh.interval', { gap })}
        </p>
        {gap !== undefined && gap > 300 && <p className="mt-1 text-label text-warn">{t('refresh.retake')}</p>}
      </section>
      <section className="space-y-3 rounded-surface border border-hairline bg-card p-4 text-body sm:p-6">
        <h2 className="text-title">{t('refresh.interpret')}</h2>
        {wifi?.reported && wifi.reported === cell?.reported ? (
          <p className="font-medium">{t('refresh.same_reading', { app: difference(wifi.app, cell.app) })}</p>
        ) : (
          wifi &&
          cell && (
            <p className="font-medium">
              {t('refresh.diff', { app: difference(wifi.app, cell.app), panel: difference(wifi.panel, cell.panel) })}
            </p>
          )
        )}
        <p className="text-mute">{t('refresh.method')}</p>
        <p className="text-mute">{t('refresh.privacy')}</p>
        {wifi && cell && (
          <>
            <pre className="rounded-control bg-background p-3 font-sans text-label wrap-anywhere whitespace-pre-wrap">
              {support}
            </pre>
            <CopyButton value={support} label={t('refresh.support')} showLabel className="w-full" />
          </>
        )}
      </section>
    </div>
  );
}

export function ConnectionComparison({ nodes }: { nodes: Node[] }) {
  const { t } = useTranslation();
  const [id, setId] = useState('');
  const current = nodes.find((n) => n.id === id) ?? nodes[0];
  if (!current) return null;
  return (
    <div className="space-y-4">
      <label className="flex min-w-0 flex-wrap items-center gap-3 text-body text-mute">
        {t('nodes.column_name')}
        <select
          value={current.id}
          className="min-h-10 max-w-full rounded-control border border-hairline-strong bg-card px-3 text-foreground"
          onChange={(e) => setId(e.target.value)}
        >
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </select>
      </label>
      <Readings key={current.id} node={current} />
    </div>
  );
}
