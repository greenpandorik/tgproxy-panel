import { useTranslation } from 'react-i18next';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/auth/AuthProvider';
import { PageHeader } from '@/components/common/PageHeader';
import { SectionNav, useSection } from '@/components/common/SectionNav';
import { Skeleton } from '@/components/ui/skeleton';
import { HelpButton, type HelpTopic } from '@/help';
import { ApiTokensPanel } from './ApiTokensPanel';
import { AdminsForm } from './AdminsForm';
import { BackupsForm } from './BackupsForm';
import { BrandingProfilesList } from './BrandingProfilesList';
import { IntegrationsForm } from './IntegrationsForm';
import { PreferencesForm } from './PreferencesForm';
import { PanelForm } from './PanelForm';
import { SecurityForm } from './SecurityForm';

const TAB_HELP: Record<string, HelpTopic> = {
  integrations: 'settings.integrations',
  branding: 'settings.branding',
  preferences: 'settings.branding',
  security: 'settings.security',
  admins: 'settings.admins',
  panel: 'settings.panel',
  backups: 'settings.backups',
};

export function SettingsPage() {
  const { t } = useTranslation();
  const { isOwner, isWriter, loading } = useAuth();
  const [params] = useSearchParams();
  const shared = ['panel', 'integrations', ...(isWriter ? ['branding'] : []), ...(isOwner ? ['admins', 'backups'] : [])];
  const personal = ['preferences', 'security', 'api_tokens'];
  const allowed = [...shared, ...personal];
  const [section, setSection] = useSection(allowed, 'panel');
  const items = [
    ...shared.map((value) => ({
      value,
      label: t(`workspace.settings_tab_${value}`),
      group: t('workspace.settings_group_panel'),
    })),
    ...personal.map((value) => ({
      value,
      label: t(`workspace.settings_tab_${value}`),
      group: t('workspace.settings_group_personal'),
    })),
  ];
  if (loading) return <Skeleton className="h-96 w-full rounded-surface" />;
  if (params.get('section') === 'subscription') return <Navigate to="/subscription" replace />;
  return (
    <>
      <PageHeader
        title={t('workspace.panel_settings')}
        actions={TAB_HELP[section] ? <HelpButton topic={TAB_HELP[section]} /> : undefined}
      />
      <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-start lg:gap-8">
        <SectionNav label={t('workspace.panel_settings')} items={items} value={section} onChange={setSection} />
        <section className="@container w-full min-w-0 space-y-5" aria-label={t(`workspace.settings_${section}`)}>
          {section !== 'panel' && (
            <div className="space-y-1">
              <h2 className="text-title">{t(`workspace.settings_${section}`)}</h2>
              <p className="max-w-[72ch] text-body text-mute">{t(`workspace.settings_${section}_hint`)}</p>
            </div>
          )}
          {section === 'panel' && <PanelForm />}
          {section === 'integrations' && <IntegrationsForm />}
          {section === 'preferences' && <PreferencesForm />}
          {section === 'branding' && <BrandingProfilesList />}
          {section === 'security' && <SecurityForm />}
          {section === 'api_tokens' && <ApiTokensPanel />}
          {section === 'admins' && isOwner && <AdminsForm />}
          {section === 'backups' && isOwner && <BackupsForm />}
        </section>
      </div>
    </>
  );
}
