import { ExternalLink, Monitor, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Panel, PanelBody, PanelHeader } from '@/components/common/Panel';
import { SegmentedControl } from '@/components/common/SegmentedControl';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

export type PreviewDevice = 'mobile' | 'desktop';

interface PreviewProps {
  device: PreviewDevice;
  onDevice: (device: PreviewDevice) => void;
  language: 'ru' | 'en';
  onLanguage: (language: 'ru' | 'en') => void;
  payload: string | null;
}

export function SubscriptionPreview({ language, onLanguage, device, onDevice, payload }: PreviewProps) {
  const { t } = useTranslation();
  const [src, setSrc] = useState('');

  useEffect(() => {
    if (!payload) return;
    const handle = window.setTimeout(() => {
      const bytes = new TextEncoder().encode(payload);
      const encoded = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
      const query = new URLSearchParams({ language, settings: encoded });
      setSrc(`/api/v1/settings/subscription-page/preview?${query.toString()}`);
    }, 350);
    return () => window.clearTimeout(handle);
  }, [payload, language]);

  return (
    <aside className="min-w-0 xl:sticky xl:top-2 xl:self-start">
      <Panel>
        <PanelHeader
          title={t('settings.subpage_preview')}
          actions={
            <div
              role="group"
              aria-label={t('adminRefresh.subscription.width')}
              className="inline-flex rounded-control bg-background p-0.5"
            >
              {(['mobile', 'desktop'] as const).map((value) => {
                const Icon = value === 'mobile' ? Smartphone : Monitor;
                return (
                  <Button
                    key={value}
                    type="button"
                    variant={device === value ? 'secondary' : 'ghost'}
                    size="icon-sm"
                    className="h-8 w-10"
                    aria-label={t(`adminRefresh.subscription.${value}`)}
                    title={t(`adminRefresh.subscription.${value}`)}
                    aria-pressed={device === value}
                    onClick={() => onDevice(value)}
                  >
                    <Icon aria-hidden="true" />
                  </Button>
                );
              })}
            </div>
          }
        />
        <PanelBody className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              label={t('adminRefresh.subscription.language')}
              value={language}
              onChange={onLanguage}
              options={[
                { value: 'ru', label: 'RU' },
                { value: 'en', label: 'EN' },
              ]}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!src || !payload}
              onClick={() => window.open(src, '_blank', 'noopener')}
            >
              <ExternalLink />
              {t('settings.subpage_preview_open')}
            </Button>
          </div>
          {!payload && (
            <p role="status" className="text-label text-warn">
              {t('settings.subpage_preview_stale')}
            </p>
          )}
          <div
            className={cn(
              'mx-auto overflow-x-auto rounded-surface border border-hairline-strong bg-background',
              device === 'mobile' && 'max-w-[390px]',
              !payload && 'opacity-50',
            )}
          >
            {src ? (
              <iframe
                title={t('settings.subpage_preview')}
                sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
                src={src}
                className={cn('block h-[clamp(20rem,62dvh,42rem)] w-full border-0', device === 'desktop' && 'min-w-[560px]')}
              />
            ) : payload ? (
              <Skeleton className="h-[clamp(20rem,62dvh,42rem)] w-full rounded-none" />
            ) : null}
          </div>
          <p className="text-label text-mute">{t('adminRefresh.subscription.example')}</p>
        </PanelBody>
      </Panel>
    </aside>
  );
}
