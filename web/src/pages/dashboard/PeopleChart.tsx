import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { chartTextClass, gridProps, xAxisProps, yAxisProps } from '@/components/common/chartTheme';

import type { MonitoringRange } from '@/api/monitoring';
import type { DashboardTrends } from '@/api/types';

const hours = { '1h': 1, '6h': 6, '24h': 24, '7d': 168 };
const minutes = { '1h': 1, '6h': 5, '24h': 20, '7d': 120 };

export default function PeopleChart({ trends, range }: { trends: DashboardTrends; range: MonitoringRange }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const end = Date.parse(trends.as_of || trends.people[trends.people.length - 1].t);
  const duration = hours[range] * 3600000;
  const step = minutes[range] * 60000;
  const data: { t: number; count: number | null }[] = [];
  for (const point of trends.people) {
    const time = Date.parse(point.t);
    const previous = data.at(-1);
    // The API groups by Unix time bucket, using the last sample as its timestamp.
    if (previous && Math.floor(time / step) > Math.floor(previous.t / step) + 1) {
      data.push({ t: previous.t + step, count: null });
    }
    data.push({ t: time, count: point.people_online });
  }
  const clock = new Intl.DateTimeFormat(
    i18n.language,
    range === '7d' ? { month: 'short', day: 'numeric' } : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  );
  const full = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  return (
    <div className={chartTextClass + ' h-full'} aria-label={t('common.people_online')}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 15, bottom: 3, left: 0 }}>
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--brand-primary)" stopOpacity={0.34} />
              <stop offset="100%" stopColor="var(--brand-primary)" stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid {...gridProps} strokeDasharray="3 4" />
          <XAxis
            {...xAxisProps}
            type="number"
            domain={[end - duration, end]}
            ticks={[4, 3, 2, 1, 0].map((n) => end - (duration * n) / 4)}
            minTickGap={18}
            tickFormatter={(value: number) => clock.format(value)}
          />
          <YAxis {...yAxisProps} allowDecimals={false} width={34} tickCount={5} />
          <Tooltip
            isAnimationActive={false}
            labelFormatter={(value) => full.format(Number(value))}
            contentStyle={{ background: 'var(--bg-3)', border: '1px solid var(--line-2)', borderRadius: 8, fontSize: 13 }}
          />
          <Area
            dataKey="count"
            name={t('common.people_online')}
            type="linear"
            connectNulls={false}
            stroke="var(--brand-primary)"
            strokeWidth={2.25}
            fill={`url(#${id})`}
            fillOpacity={1}
            isAnimationActive={false}
            dot={data.length < 10 ? { r: 2.5 } : false}
            activeDot={{ r: 4 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
