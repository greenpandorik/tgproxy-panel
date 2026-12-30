import { useTranslation } from 'react-i18next';

import { TabsContent } from '@/components/ui/tabs';
import { formatDateTime } from '@/lib/format';
import { telemtLimitsToForm } from '@/lib/units';

import { LIMIT_FIELD_NAMES } from './LimitsFields';
import { TELEMT_LIMIT_FIELDS } from './TelemtLimitsFields';
import { carrierSlug, type TransportScope } from './transport';
import { UserFacts } from './UserOverview';

import type { AccessKey } from '@/api/types';

interface ReadOnlyUserTabsProps {
  user: AccessKey;
  nodesTotal: number;
  scope: TransportScope;
}

export function ReadOnlyUserTabs({ user, nodesTotal, scope }: ReadOnlyUserTabsProps) {
  const { t, i18n } = useTranslation();
  const telemt = scope === 'telemt' || scope === 'mixed';
  const legacy = scope === 'tproxy' || scope === 'mixed';
  const limits = telemtLimitsToForm(user.telemt_limits);
  return (
    <>
      <TabsContent value="main" className="space-y-5">
        <UserFacts user={user} measured={telemt} nodesTotal={nodesTotal} />
        <dl className="grid gap-3 wrap-anywhere [&_dt]:text-label [&_dt]:text-mute">
          <div>
            <dt>{t('users.field_expires')}</dt>
            <dd>{user.expires_at ? formatDateTime(user.expires_at, i18n.language) : t('keys.no_expiry')}</dd>
          </div>
          {user.owner_label && (
            <div>
              <dt>{t('users.field_contact')}</dt>
              <dd>{user.owner_label}</dd>
            </div>
          )}
          {user.note && (
            <div>
              <dt>{t('keys.field_note')}</dt>
              <dd className="whitespace-pre-line">{user.note}</dd>
            </div>
          )}
        </dl>
        <p className="text-label text-mute">{t('users.created_at', { date: formatDateTime(user.created_at, i18n.language) })}</p>
      </TabsContent>
      <TabsContent value="access" className="space-y-4">
        <h3 className="text-body font-semibold">{t('keys.field_nodes')}</h3>
        <ul className="divide-y divide-hairline">
          {user.nodes.map((node) => (
            <li key={node.node_id} className="space-y-1 py-3 wrap-anywhere">
              <p>{node.node_name}</p>
              <p className="mono text-mono text-mute">{node.hostname}</p>
            </li>
          ))}
        </ul>
        {user.nodes.length === 0 && <p className="text-mute">{t('keys.no_nodes')}</p>}
        {legacy && (
          <p>
            {t('keys.field_carrier_mode')} · {t(`keys.carrier_${carrierSlug(user.carrier_mode)}`)}
          </p>
        )}
      </TabsContent>
      <TabsContent value="limits">
        <dl className="divide-y divide-hairline [&>div]:flex [&>div]:justify-between [&>div]:gap-3 [&>div]:py-3 [&_dt]:text-mute">
          {telemt &&
            TELEMT_LIMIT_FIELDS.map(({ name }) => (
              <div key={name}>
                <dt>{t(`keys.telemt_limit_${name}`)}</dt>
                <dd>{limits[name] || t('users.no_limit')}</dd>
              </div>
            ))}
          {telemt && limits.quota_gb && (
            <div>
              <dt>{t('keys.telemt_quota_period')}</dt>
              <dd>{t(`keys.telemt_quota_period_${limits.quota_period || 'none'}`)}</dd>
            </div>
          )}
          {legacy &&
            LIMIT_FIELD_NAMES.map((name) => (
              <div key={name}>
                <dt>{t(`keys.limit_${name}`)}</dt>
                <dd>{user.limits?.[name] || t('users.no_limit')}</dd>
              </div>
            ))}
        </dl>
        {scope === 'none' && <p className="text-mute">{t('common.not_available')}</p>}
      </TabsContent>
    </>
  );
}
