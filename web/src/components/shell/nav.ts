import type { TFunction } from 'i18next';
import type { LucideIcon } from 'lucide-react';
import { Activity, createLucideIcon, LayoutDashboard, PanelsTopLeft, Server, Settings, Users } from 'lucide-react';

// Split the bridge and clock hands so each part can move independently, as in pqoqubbw/icons.
const Link2 = createLucideIcon({
  name: 'link-2',
  node: [
    ['path', { key: 'left', d: 'M9 17H7A5 5 0 0 1 7 7h2M8 12h4' }],
    ['path', { key: 'right', d: 'M15 7h2a5 5 0 1 1 0 10h-2M16 12h-4' }],
  ],
});

const History = createLucideIcon({
  name: 'history',
  node: [
    ['path', { key: 'arrow', d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5' }],
    ['line', { key: 'long', x1: 12, y1: 12, x2: 12, y2: 7 }],
    ['line', { key: 'short', x1: 12, y1: 12, x2: 16, y2: 14 }],
  ],
});

export interface NavItem {
  to: string;
  icon: LucideIcon;
  labelKey: string;
  /** Matches only the exact path (used for both NavLink `end` and breadcrumb lookup). */
  end?: boolean;
}

export interface NavGroup {
  labelKey: string;
  items: NavItem[];
  qualified?: boolean;
}

export const NAV_GROUPS: NavGroup[] = [
  {
    labelKey: 'nav.group_overview',
    items: [
      { to: '/', icon: LayoutDashboard, labelKey: 'nav.dashboard', end: true },
      { to: '/monitoring', icon: Activity, labelKey: 'nav.monitoring' },
    ],
  },
  {
    labelKey: 'nav.group_infrastructure',
    items: [
      { to: '/nodes', icon: Server, labelKey: 'nav.nodes' },
      { to: '/sites', icon: PanelsTopLeft, labelKey: 'nav.sites' },
    ],
  },
  {
    labelKey: 'nav.group_access',
    items: [
      { to: '/users', icon: Users, labelKey: 'nav.users' },
      { to: '/subscription', icon: Link2, labelKey: 'nav.subscription_page' },
    ],
  },
  {
    labelKey: 'nav.group_system',
    items: [
      { to: '/audit', icon: History, labelKey: 'nav.audit' },
      { to: '/settings', icon: Settings, labelKey: 'nav.settings' },
    ],
  },
];

/** Flat list in rail order - used by the breadcrumb and the command palette. */
export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

export function navGroupOf(item: NavItem): NavGroup | undefined {
  return NAV_GROUPS.find((group) => group.items.includes(item));
}

export function navLabel(item: NavItem, t: TFunction): string {
  const group = navGroupOf(item);
  return group?.qualified ? `${t(group.labelKey)} · ${t(item.labelKey)}` : t(item.labelKey);
}

/** Finds the nav section a given pathname belongs to, for the topbar breadcrumb. */
export function navItemForPath(pathname: string): NavItem | undefined {
  if (pathname === '/') return NAV_ITEMS.find((i) => i.to === '/');
  return [...NAV_ITEMS].reverse().find((item) => item.to !== '/' && pathname.startsWith(item.to));
}
