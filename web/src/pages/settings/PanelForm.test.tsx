import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import '@/i18n';
import { setLang } from '@/i18n';

import { AuthProvider } from '@/auth/AuthProvider';

import { Toaster } from '@/components/ui/toast';

import { PanelForm } from './PanelForm';

import type { Settings } from '@/api/types';

const ME = { id: 'u1', username: 'root', role: 'owner', totp_enabled: false, features: { totp: true } };

const SETTINGS: Settings = {
  apply_interval: 45,
  offline_after: 90,
  telegram_alerts: { enabled: true, bot_token_set: true, chat_id: '42', language: 'ru' },
  backup_schedule: { enabled: false, hour: 3, keep: 7 },
  subscription_page: {
    language: 'ru',
    title_ru: '',
    title_en: '',
    intro_ru: '',
    intro_en: '',
    tls_button_ru: '',
    tls_button_en: '',
    tls_note_ru: '',
    tls_note_en: '',
    web_button_ru: '',
    web_button_en: '',
    web_note_ru: '',
    web_note_en: '',
    support_label_ru: '',
    support_label_en: '',
    support_url: '',
    hide_support: false,
    show_fake_tls: true,
    show_web: true,
    show_backup_domains: true,
    show_status: true,
    show_qr: true,
    hidden_nodes: [],
  },
};

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => {
  setLang('en');
  localStorage.clear();
  document.cookie = 'tgwp_csrf=test-csrf';
});

it('sends the chosen notification language with the test message and the saved settings', async () => {
  const bodies: Record<string, unknown> = {};
  globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.body) bodies[`${init.method} ${path}`] = JSON.parse(String(init.body));
    if (path.endsWith('/auth/me')) return json(ME);
    if (path.endsWith('/settings/telegram/test')) return json({ ok: true });
    if (path.endsWith('/settings')) return json(SETTINGS);
    return json({ error: { code: 'not_found', message: 'nope' } }, 404);
  }) as typeof fetch;

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AuthProvider>
          <PanelForm />
          <Toaster />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const select = await screen.findByLabelText('Notification language');
  expect(select).toHaveValue('ru');
  await userEvent.selectOptions(select, 'en');

  await userEvent.click(screen.getByRole('button', { name: 'Send test message' }));
  await waitFor(() => expect(bodies['POST /api/v1/settings/telegram/test']).toMatchObject({ language: 'en' }));

  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(bodies['PUT /api/v1/settings']).toMatchObject({ telegram_alerts: { chat_id: '42', language: 'en' } }),
  );
});

it('summarizes changes, rejects out-of-range intervals and discards the draft without a write', async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init?.method ?? 'GET');
      return json(String(input).endsWith('/auth/me') ? ME : SETTINGS);
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AuthProvider>
          <PanelForm />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const interval = await screen.findByRole('spinbutton', { name: 'Apply changes every' });
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  await userEvent.clear(interval);
  await userEvent.type(interval, '9');
  expect(await screen.findByText('Check the intervals')).toBeInTheDocument();
  expect(save).toBeDisabled();
  await userEvent.type(interval, '0');
  expect(await screen.findByText(/Apply interval 45 → 90/)).toBeInTheDocument();
  expect(save).toBeEnabled();
  await userEvent.type(screen.getByLabelText('Bot token'), 'edited');
  expect(screen.getByRole('status')).not.toHaveTextContent('edited');
  await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(interval).toHaveValue(45);
  expect(screen.getByLabelText('Bot token')).toHaveValue('');
  expect(save).toBeDisabled();
  expect(screen.getByText('No changes')).toBeInTheDocument();
  expect(calls).not.toContain('PUT');
  expect(window.localStorage.getItem('tgwp.draft.settings-panel')).toBeNull();
});

it.each([
  { role: 'viewer', enabled: false, language: 'ru', status: 'Выключены' },
  { role: 'viewer', enabled: true, language: 'en', status: 'On' },
  { role: 'admin', enabled: true, language: 'ru', status: 'Включены' },
  { role: 'admin', enabled: false, language: 'en', status: 'Off' },
] as const)(
  'shows a localized read-only Telegram status to $role when alerts are $status',
  async ({ role, enabled, language, status }) => {
    setLang(language);
    const settings = { ...SETTINGS, telegram_alerts: { ...SETTINGS.telegram_alerts, enabled } };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => json(String(input).endsWith('/auth/me') ? { ...ME, role } : settings)),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <AuthProvider>
            <PanelForm />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(status)).toBeVisible();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.queryByRole('button', { name: /Сохранить|Save/ })).toBeNull();
    if (enabled) expect(screen.getByText('42')).toBeVisible();
  },
);
