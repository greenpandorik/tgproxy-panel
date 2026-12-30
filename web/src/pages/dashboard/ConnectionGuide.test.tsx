import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it } from 'vitest';
import { setLang } from '@/i18n';
import { writeDraft } from '@/lib/drafts';
import { ReportingStrip, ServerStatus } from '@/pages/nodes/ServerStatus';
import { ConnectionGuide } from './ConnectionGuide';
import type { Node } from '@/api/types';

const node = { id: 'a', name: 'Oslo', hostname: 'no.example.com', status: 'pending', last_seen_at: null } as Node;

beforeEach(() => {
  localStorage.clear();
  setLang('en');
});

it('distinguishes an uninstalled agent, registration without a heartbeat and loss of contact', () => {
  const view = render(<ServerStatus node={node} />);
  expect(screen.getByText('Awaiting agent')).toBeVisible();
  view.rerender(<ServerStatus node={{ ...node, status: 'offline' }} />);
  expect(screen.getByText('Awaiting report')).toBeVisible();
  view.rerender(<ServerStatus node={{ ...node, status: 'offline', last_seen_at: '2026-03-01T10:00:00Z' }} />);
  expect(screen.getByText('Offline')).toBeVisible();
});

it('offers the installation and local draft only to writers', () => {
  writeDraft('user-create', { label: 'Demo' });
  const view = render(
    <MemoryRouter>
      <ConnectionGuide node={node} writer />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: 'Install agent' })).toHaveAttribute('href', '/nodes/a?section=settings');
  expect(screen.getByRole('link', { name: 'Resume draft' })).toHaveAttribute('href', '/users?create=1');
  view.rerender(
    <MemoryRouter>
      <ConnectionGuide node={node} writer={false} />
    </MemoryRouter>,
  );
  expect(screen.queryByRole('link', { name: 'Install agent' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Resume draft' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open server' })).toHaveAttribute('href', '/nodes/a');
});

it('does not present missing samples as downtime', () => {
  const view = render(<ReportingStrip buckets="loading" />);
  expect(screen.queryByText('No data')).toBeNull();
  view.rerender(<ReportingStrip buckets="unavailable" />);
  expect(screen.getByText('Unavailable')).toBeVisible();
  view.rerender(<ReportingStrip buckets={[]} />);
  expect(screen.getByText('No data')).toBeVisible();
  view.rerender(<ReportingStrip buckets={[0, 1, 1, 47]} />);
  expect(screen.getByRole('img', { name: /3 of 48 half-hour intervals/ }).children).toHaveLength(48);
});
