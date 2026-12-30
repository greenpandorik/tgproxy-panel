import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '@/i18n';
import { setLang } from '@/i18n';

import { SubscriptionPageForm } from './SubscriptionPageForm';
import { SubscriptionSettingsPage } from './SubscriptionSettingsPage';

const auth = vi.hoisted(() => ({ isOwner: true, isWriter: true }));
vi.mock('@/auth/AuthProvider', () => ({ useAuth: () => auth }));

const PAGE = {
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
  web_note_ru: 'Старая подпись',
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
};

function reply(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

function renderForm(sent: unknown[], route?: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith('/api/v1/settings') && init?.method === 'PUT') {
        sent.push(JSON.parse(String(init.body)));
        return reply({ apply_interval: 45, subscription_page: PAGE });
      }
      if (path.endsWith('/api/v1/settings')) return reply({ apply_interval: 45, subscription_page: PAGE });
      if (path.endsWith('/api/v1/branding')) return reply({ support_link: 'https://t.me/branding_help' });
      if (path.includes('/api/v1/nodes')) return reply({ items: [], total: 0 });
      return reply({});
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      {route ? (
        <MemoryRouter initialEntries={[route]}>
          <SubscriptionSettingsPage />
        </MemoryRouter>
      ) : (
        <SubscriptionPageForm />
      )}
    </QueryClientProvider>,
  );
}

describe('SubscriptionPageForm', () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    setLang('ru');
    auth.isOwner = true;
    auth.isWriter = true;
  });

  it('shows the standard texts as placeholders in the chosen language and resets an own text', async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    renderForm(sent);

    const webNote = await screen.findByLabelText('Подпись под кнопкой WEB');
    expect(webNote).toHaveValue('Старая подпись');
    expect(screen.getByLabelText('Кнопка Fake-TLS')).toHaveAttribute('placeholder', 'Подключить через Fake-TLS');

    await user.click(screen.getByRole('button', { name: 'Вернуть стандартный' }));
    expect(screen.getByLabelText('Подпись под кнопкой WEB')).toHaveValue('');
    expect(screen.getByLabelText('Подпись под кнопкой WEB')).toHaveAttribute(
      'placeholder',
      'На телефоне нужен Telegram 13.0 или новее, на компьютере — последняя версия.',
    );

    await user.click(screen.getByRole('radio', { name: 'На английском' }));
    expect(screen.getByLabelText('Кнопка Fake-TLS')).toHaveAttribute('placeholder', 'Connect via Fake-TLS');
    await user.type(screen.getByLabelText('Кнопка Fake-TLS'), '  Connect  ');

    await user.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    const body = (sent[0] as { subscription_page: Record<string, unknown> }).subscription_page;
    expect(body.web_note_ru).toBe('');
    expect(body.tls_button_en).toBe('Connect');
    expect(body).not.toHaveProperty('platform');
    expect(body).not.toHaveProperty('show_guide');
  });

  it('falls back to the branding link and refuses an unsafe support link', async () => {
    const user = userEvent.setup();
    renderForm([]);

    const url = await screen.findByLabelText('Ссылка');
    await waitFor(() => expect(screen.getByText(/https:\/\/t\.me\/branding_help/)).toBeInTheDocument());
    await user.type(url, 'javascript:alert(1)');
    expect(await screen.findByText(/Нужна ссылка, которая начинается с https/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled();

    await user.click(screen.getByRole('switch', { name: 'Показывать кнопку поддержки' }));
    expect(screen.queryByLabelText('Ссылка')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled());
  });
  it('previews unsaved text, language and viewport without changing the saved page language', async () => {
    const sent: unknown[] = [];
    renderForm(sent);
    const title = await screen.findByLabelText('Заголовок');
    await userEvent.type(title, 'Пробный текст');
    await waitFor(() => expect(document.querySelector('iframe[title="Предпросмотр"]')).toBeInTheDocument(), { timeout: 2000 });
    const frame = document.querySelector('iframe')!;
    const preview = () => new URL(frame.getAttribute('src')!, window.location.href).searchParams;
    await waitFor(() => {
      const bytes = Uint8Array.from(atob(preview().get('settings')!), (c) => c.charCodeAt(0));
      expect(JSON.parse(new TextDecoder().decode(bytes))).toMatchObject({ title_ru: 'Пробный текст' });
    });
    const desktop = screen.getByRole('button', { name: 'Компьютер' });
    await userEvent.click(desktop);
    expect(desktop).toHaveAttribute('aria-pressed', 'true');
    const mobile = screen.getByRole('button', { name: 'Телефон' });
    expect(mobile).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(mobile);
    expect(mobile).toHaveAttribute('aria-pressed', 'true');
    expect(desktop).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Язык предпросмотра' })).getByRole('radio', { name: 'EN' }),
    );
    await waitFor(() => expect(preview().get('language')).toBe('en'));
    expect(screen.getByRole('combobox')).toHaveValue('ru');
    await userEvent.click(screen.getByRole('radio', { name: 'На русском' }));
    expect(screen.getByLabelText('Заголовок')).toHaveValue('Пробный текст');
    await userEvent.click(screen.getByRole('button', { name: 'Отменить' }));
    expect(screen.getByLabelText('Заголовок')).toHaveValue('');
    expect(sent).toHaveLength(0);
  });

  it('retains the selected desktop preview and text across a phone editing round trip', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width') }));
    renderForm([]);
    await userEvent.type(await screen.findByLabelText('Заголовок'), 'Тест');
    expect(document.querySelector('iframe')).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: 'Предпросмотр' }));
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Компьютер' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Тексты' }));
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByLabelText('Заголовок')).toHaveValue('Тест');
    await userEvent.type(screen.getByLabelText('Заголовок'), ' 2');
    await userEvent.click(screen.getByRole('radio', { name: 'Предпросмотр' }));
    expect(screen.getByRole('button', { name: 'Компьютер' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Телефон' })).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    const settings = new URL(document.querySelector('iframe')!.src).searchParams.get('settings')!;
    const bytes = Uint8Array.from(atob(settings), (c) => c.charCodeAt(0));
    expect(JSON.parse(new TextDecoder().decode(bytes))).toMatchObject({ title_ru: 'Тест 2' });
  });

  it.each(['ru', 'en'])('keeps a viewer out of service and preview on a direct link (%s)', async (lang) => {
    setLang(lang as 'ru' | 'en');
    auth.isOwner = false;
    auth.isWriter = false;
    renderForm([], '/subscription?section=service');
    expect(
      await screen.findByText(lang === 'ru' ? /«Домен и сервис» и предпросмотр/ : /Only owners and administrators/),
    ).toBeVisible();
    expect(await screen.findByText('Старая подпись')).toBeVisible();
    expect(document.querySelector('iframe, form, input, textarea')).toBeNull();
    expect(screen.queryByRole('navigation', { name: /Подписка|Subscription/ })).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/subscription-service'))).toBe(false);
  });

  it('lets an administrator inspect the service without owner actions', async () => {
    setLang('en');
    auth.isOwner = false;
    renderForm([], '/subscription?section=service');
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/subscription-service'))).toBe(true),
    );
    expect(await screen.findByText(/Only the owner/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
