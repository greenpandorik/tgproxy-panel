import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { PageHeader } from '@/components/common/PageHeader';
import { SectionTabs, useSection } from '@/components/common/SectionNav';
import { HelpButton } from '@/help';

import { SubscriptionPageForm } from './SubscriptionPageForm';
import { SubscriptionServiceSection } from './SubscriptionServicePage';

export function SubscriptionSettingsPage() {
  const { t } = useTranslation();
  const { isWriter, loading } = useAuth();
  const [section, setSection] = useSection(isWriter ? ['look', 'service'] : ['look'], 'look');
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t('nav.subscription_page')}
        actions={<HelpButton topic={section === 'service' ? 'subscription.service' : 'settings.subscription'} />}
      />
      {isWriter ? (
        <SectionTabs
          label={t('workspace.subscription_navigation')}
          value={section}
          onChange={setSection}
          items={[
            { value: 'look', label: t('workspace.subscription_tab_look') },
            { value: 'service', label: t('workspace.subscription_tab_service') },
          ]}
        />
      ) : (
        !loading && (
          <p role="status" className="text-body text-mute">
            {t('adminRefresh.subscription.restricted')}
          </p>
        )
      )}
      {section === 'service' ? <SubscriptionServiceSection /> : <SubscriptionPageForm />}
    </div>
  );
}
