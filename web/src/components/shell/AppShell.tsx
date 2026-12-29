import { Component, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router-dom';

import { ErrorState } from '@/components/common/ErrorState';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { HelpProvider } from '@/help';
import { useTheme } from '@/theme/ThemeProvider';

import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

// An open tab may request an old page chunk after the panel has been updated.
class PageBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function AppShell() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [pathname]);
  const { collapsed, setCollapsed } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  return (
    <HelpProvider>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-card focus:p-3"
      >
        {t('shell.skip_content')}
      </a>
      <div className="flex h-dvh overflow-hidden bg-background">
        <aside
          className={
            'hidden shrink-0 py-3 pl-3 transition-[width] duration-base ease-out lg:block ' +
            (collapsed ? 'w-[84px]' : 'w-[276px]')
          }
        >
          <Sidebar collapsed={collapsed} onToggleCollapsed={() => setCollapsed(!collapsed)} />
        </aside>

        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent side="left" className="w-64 p-0">
            <SheetTitle className="sr-only">{t('shell.menu')}</SheetTitle>
            <Sidebar inDrawer onNavigate={() => setMobileOpen(false)} />
          </SheetContent>
        </Sheet>

        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar onOpenMenu={() => setMobileOpen(true)} onOpenCommand={() => setCommandOpen(true)} />
          {/*
            The page's own rhythm, set once here: 16/24px of ground around the
            content and 24px between the blocks a page stacks. Panels inside a
            block still sit 16px apart, so a row of tiles reads as one thing and
            the sections read as several.
          */}
          <main ref={mainRef} id="main-content" tabIndex={-1} className="flex-1 overflow-y-auto px-4 pt-1 pb-6 sm:px-6">
            <div className="flex w-full flex-col gap-6">
              <PageBoundary
                key={pathname}
                fallback={
                  <ErrorState
                    message={t('common.page_error')}
                    retryLabel={t('common.refresh')}
                    onRetry={() => window.location.reload()}
                  />
                }
              >
                <Suspense
                  fallback={
                    <p role="status" className="py-6 text-body text-mute">
                      {t('common.state.loading')}
                    </p>
                  }
                >
                  <Outlet />
                </Suspense>
              </PageBoundary>
            </div>
          </main>
        </div>

        <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
      </div>
    </HelpProvider>
  );
}
