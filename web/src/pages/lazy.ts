import { lazy } from 'react';

export const DashboardPage = lazy(() => import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
export const AuditPage = lazy(() => import('@/pages/audit/AuditPage').then((m) => ({ default: m.AuditPage })));
export const MonitoringPage = lazy(() =>
  import('@/pages/monitoring/MonitoringPage').then((m) => ({ default: m.MonitoringPage })),
);
export const NodeDetailPage = lazy(() => import('@/pages/nodes/NodeDetailPage').then((m) => ({ default: m.NodeDetailPage })));
export const NodesPage = lazy(() => import('@/pages/nodes/NodesPage').then((m) => ({ default: m.NodesPage })));
export const SettingsPage = lazy(() => import('@/pages/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })));
export const SiteTemplatesPage = lazy(() =>
  import('@/pages/sites/SiteTemplatesPage').then((m) => ({ default: m.SiteTemplatesPage })),
);
export const SubscriptionSettingsPage = lazy(() =>
  import('@/pages/subscription/SubscriptionSettingsPage').then((m) => ({ default: m.SubscriptionSettingsPage })),
);
export const UsersPage = lazy(() => import('@/pages/users/UsersPage').then((m) => ({ default: m.UsersPage })));
export const TemplateEditorPage = lazy(() =>
  import('@/pages/sites/TemplateEditorPage').then((m) => ({ default: m.TemplateEditorPage })),
);
