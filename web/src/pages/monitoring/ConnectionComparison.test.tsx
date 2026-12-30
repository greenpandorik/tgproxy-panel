import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import { setLang } from '@/i18n';
import { ConnectionComparison } from './ConnectionComparison';

import type { Node } from '@/api/types';

it('compares one server at a time, omits stale telemetry and keeps the summary anonymous', async () => {
  setLang('en');
  const user = userEvent.setup();
  const node = {
    id: 'a',
    name: 'Private name',
    hostname: 'origin.example.com',
    public_ip: '192.0.2.1',
    status: 'online',
    last_seen_at: new Date().toISOString(),
    health: { effective_latency_ms: 18 },
  } as Node;
  const second = { ...node, id: 'b', name: 'Second' };
  const view = render(<ConnectionComparison nodes={[node, second]} />);
  await user.type(screen.getByLabelText('Wi-Fi'), '42');
  await user.click(screen.getByRole('button', { name: /Record reading · Wi-Fi/ }));
  view.rerender(
    <ConnectionComparison nodes={[{ ...node, last_seen_at: new Date(Date.now() - 125000).toISOString() }, second]} />,
  );
  await user.type(screen.getByLabelText('Mobile'), '126');
  await user.click(screen.getByRole('button', { name: /Record reading · Mobile/ }));
  expect(screen.getByText(/App difference — 84 ms/)).toBeVisible();
  const support = view.container.querySelector('pre')!.textContent;
  expect(support).toContain('18 ms');
  expect(support).toContain('126 ms');
  expect(support).not.toMatch(/Private name|example\.com|192\.0\.2|https?:|secret/i);
  expect(support?.match(/18 ms/g)).toHaveLength(1);
  await user.selectOptions(screen.getByRole('combobox'), 'b');
  expect(view.container.querySelector('pre')).toBeNull();
  expect(screen.getByLabelText('Wi-Fi')).toHaveValue('');
});
