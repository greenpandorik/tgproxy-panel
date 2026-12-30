import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import '@/i18n';
import { setLang } from '@/i18n';

import { AuditPage } from './AuditPage';

import type { AuditEntry } from '@/api/types';

const ENTRY: AuditEntry = {
  id: 1,
  username: 'root',
  action: 'auth.login',
  target_type: 'admin',
  target_id: '1c403781-0000-0000-0000-000000000000',
  meta: null,
  ip: '127.0.0.1',
  created_at: '2026-09-30T20:33:00Z',
};

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AuditPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AuditPage', () => {
  beforeEach(() => {
    setLang('en');
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://panel.test');
      if (url.pathname === '/api/v1/nodes') return json({ items: [] });
      if (url.pathname === '/api/v1/audit') {
        return url.searchParams.has('user') ? json({ items: [], total: 0 }) : json({ items: [ENTRY], total: 1 });
      }
      return json({ error: { code: 'not_found', message: 'nope' } }, 404);
    }) as typeof fetch;
  });

  it('offers to reset the filters when nothing matches them', async () => {
    const user = userEvent.setup();
    renderPage();

    expect((await screen.findAllByText('Signed in')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Reset filters' })).toBeNull();

    await user.type(screen.getByRole('textbox', { name: 'Account' }), 'nobody');

    expect(await screen.findByText('Nothing matches these filters')).toBeInTheDocument();
    const resets = screen.getAllByRole('button', { name: 'Reset filters' });
    await user.click(resets[resets.length - 1]);

    expect((await screen.findAllByText('Signed in')).length).toBeGreaterThan(0);
    expect(screen.getByRole('textbox', { name: 'Account' })).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Reset filters' })).toBeNull();
  });

  it('groups events by local date and discloses technical details on demand', async () => {
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const entries = [
      { ...ENTRY, result: 'success', created_at: now.toISOString() },
      {
        ...ENTRY,
        id: 2,
        result: 'error',
        action: 'auth.login_failed',
        created_at: now.toISOString(),
        meta: { reason: 'denied' },
      },
      { ...ENTRY, id: 3, action: 'node.apply', created_at: yesterday.toISOString() },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        json(String(input).includes('/audit') ? { items: entries, total: entries.length } : { items: [] }),
      ),
    );
    renderPage();

    expect(await screen.findByRole('heading', { name: /^Today,/ })).toBeVisible();
    expect(screen.getByRole('heading', { name: /^Yesterday,/ })).toBeVisible();
    expect(screen.getByText('No result')).toBeInTheDocument();
    expect(screen.queryByText(ENTRY.ip)).toBeNull();
    const failed = screen.getByRole('button', { name: /Failed sign-in/ });
    await userEvent.click(failed);
    expect(screen.getByText(ENTRY.ip)).toBeVisible();
    expect(screen.getByText(/"reason": "denied"/)).toBeVisible();
    await userEvent.click(failed);
    expect(screen.queryByText(ENTRY.ip)).toBeNull();
  });

  it('uses the server result filter across pages, keeps the account and resets pagination', async () => {
    const requests: URLSearchParams[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://panel.test');
        if (!url.pathname.endsWith('/audit')) return json({ items: [] });
        requests.push(url.searchParams);
        const error = url.searchParams.get('result') === 'error';
        return json({
          items: [{ ...ENTRY, result: error ? 'error' : 'success', action: error ? 'auth.login_failed' : 'auth.login' }],
          total: error ? 1 : 52,
        });
      }),
    );
    renderPage();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Account' }), 'root');
    await waitFor(() => expect(requests.at(-1)?.get('user')).toBe('root'));
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await waitFor(() => expect(requests.at(-1)?.get('page')).toBe('2'));
    await userEvent.click(screen.getByRole('button', { name: 'Errors' }));
    expect(await screen.findByText('Failed sign-in')).toBeInTheDocument();
    expect(requests.at(-1)?.get('result')).toBe('error');
    expect(requests.at(-1)?.get('user')).toBe('root');
    expect(requests.at(-1)?.get('page')).toBe('1');
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Successful' }));
    await waitFor(() => expect(requests.at(-1)?.get('result')).toBe('success'));
    await userEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(await screen.findByRole('button', { name: 'All events' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(requests.at(-1)?.has('result')).toBe(false));
  });
});
