import { Ellipsis } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink, useLocation } from 'react-router-dom';

import { NAV_ITEMS, navItemForPath } from './nav';

const primary = ['/', '/nodes', '/users', '/monitoring'].map((path) => NAV_ITEMS.find((item) => item.to === path)!);
const itemStyle =
  'flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 px-0.5 text-[10px] font-medium text-mute hover:text-foreground aria-[current=page]:text-brand-ink aria-expanded:text-brand-ink';

export function MobileNav({ open, onMore }: { open: boolean; onMore: () => void }) {
  const { t } = useTranslation();
  const active = navItemForPath(useLocation().pathname);
  return (
    <nav
      aria-label={t('refresh.quick_nav')}
      className="grid shrink-0 grid-cols-5 border-t border-hairline bg-sidebar pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      {primary.map(({ to, icon: Icon, labelKey, end }) => (
        <NavLink key={to} to={to} end={end} className={itemStyle} aria-label={t(labelKey)}>
          <Icon className="size-5" strokeWidth={1.8} aria-hidden />
          <span className="max-w-full truncate">{t(to === '/users' ? 'refresh.users_short' : labelKey)}</span>
        </NavLink>
      ))}
      <button
        type="button"
        className={itemStyle}
        aria-current={active && !primary.includes(active) ? 'page' : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={onMore}
      >
        <Ellipsis className="size-5" aria-hidden />
        {t('refresh.more')}
      </button>
    </nav>
  );
}
