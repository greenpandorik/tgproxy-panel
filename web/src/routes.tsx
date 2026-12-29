import { Navigate } from 'react-router-dom';

import type { RouteObject } from 'react-router-dom';

import { RequireAuth } from '@/auth/RequireAuth';
import { AppShell } from '@/components/shell/AppShell';
import { LoginPage } from '@/pages/LoginPage';
import { KeysRedirect } from '@/pages/users/KeysRedirect';
import * as Pages from '@/pages/lazy';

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
      { index: true, element: <Pages.DashboardPage /> },
      { path: 'nodes', element: <Pages.NodesPage /> },
      { path: 'nodes/:id', element: <Pages.NodeDetailPage /> },
      { path: 'users', element: <Pages.UsersPage /> },
      { path: 'keys', element: <KeysRedirect /> },
      { path: 'subscription', element: <Pages.SubscriptionSettingsPage /> },
      { path: 'subscription/service', element: <Navigate to="/subscription?section=service" replace /> },
      { path: 'sites', element: <Pages.SiteTemplatesPage /> },
      { path: 'sites/new', element: <Pages.TemplateEditorPage /> },
      { path: 'sites/:id', element: <Pages.TemplateEditorPage /> },
      { path: 'monitoring', element: <Pages.MonitoringPage /> },
      { path: 'audit', element: <Pages.AuditPage /> },
      { path: 'settings', element: <Pages.SettingsPage /> },
    ],
  },
];
