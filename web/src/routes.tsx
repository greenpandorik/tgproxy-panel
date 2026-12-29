import { lazy } from 'react';
import { Navigate } from 'react-router-dom';

import type { RouteObject } from 'react-router-dom';

import { RequireAuth } from '@/auth/RequireAuth';
import { AppShell } from '@/components/shell/AppShell';
import { LoginPage } from '@/pages/LoginPage';
import { KeysRedirect } from '@/pages/users/KeysRedirect';

const DashboardPage = lazy(() => import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const AuditPage = lazy(() => import('@/pages/audit/AuditPage').then((m) => ({ default: m.AuditPage })));
const MonitoringPage = lazy(() => import('@/pages/monitoring/MonitoringPage').then((m) => ({ default: m.MonitoringPage })));
const NodeDetailPage = lazy(() => import('@/pages/nodes/NodeDetailPage').then((m) => ({ default: m.NodeDetailPage })));
const NodesPage = lazy(() => import('@/pages/nodes/NodesPage').then((m) => ({ default: m.NodesPage })));
const SettingsPage = lazy(() => import('@/pages/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const SiteTemplatesPage = lazy(() => import('@/pages/sites/SiteTemplatesPage').then((m) => ({ default: m.SiteTemplatesPage })));
const SubscriptionSettingsPage = lazy(() =>
  import('@/pages/subscription/SubscriptionSettingsPage').then((m) => ({ default: m.SubscriptionSettingsPage })),
);
const UsersPage = lazy(() => import('@/pages/users/UsersPage').then((m) => ({ default: m.UsersPage })));
const TemplateEditorPage = lazy(() =>
  import('@/pages/sites/TemplateEditorPage').then((m) => ({ default: m.TemplateEditorPage })),
);

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    children: [
      { index: true, element: <DashboardPage /> },
      { path: 'nodes', element: <NodesPage /> },
      { path: 'nodes/:id', element: <NodeDetailPage /> },
      { path: 'users', element: <UsersPage /> },
      { path: 'keys', element: <KeysRedirect /> },
      { path: 'subscription', element: <SubscriptionSettingsPage /> },
      { path: 'subscription/service', element: <Navigate to="/subscription?section=service" replace /> },
      { path: 'sites', element: <SiteTemplatesPage /> },
      { path: 'sites/new', element: <TemplateEditorPage /> },
      { path: 'sites/:id', element: <TemplateEditorPage /> },
      { path: 'monitoring', element: <MonitoringPage /> },
      { path: 'audit', element: <AuditPage /> },
      { path: 'settings', element: <SettingsPage /> },
    ],
  },
];
