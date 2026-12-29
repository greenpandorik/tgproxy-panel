import { Plus, Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';

export function NoServers({ onAdd }: { onAdd?: () => void }) {
  const { t } = useTranslation();
  const { isWriter } = useAuth();
  const content = (
    <>
      <Plus aria-hidden="true" />
      {t('nodes.add')}
    </>
  );
  return (
    <section className="flex flex-col items-center rounded-surface border border-hairline-strong bg-card px-6 py-12 text-center sm:py-16">
      <div className="mb-4 flex size-12 items-center justify-center rounded-surface border border-hairline-strong bg-elevated text-brand-primary">
        <Server size={24} strokeWidth={1.7} aria-hidden="true" />
      </div>
      <h2 className="text-title font-semibold text-foreground">{t('nodes.empty_title')}</h2>
      <p className="mt-1 max-w-sm text-body text-muted-foreground">
        {t(isWriter ? 'nodes.empty_description' : 'nodes.empty_viewer')}
      </p>
      {isWriter && (
        <div className="mt-5">
          {onAdd ? (
            <Button className="server-add" type="button" onClick={onAdd}>
              {content}
            </Button>
          ) : (
            <Button className="server-add" nativeButton={false} render={<Link to="/nodes?create=1" />}>
              {content}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
