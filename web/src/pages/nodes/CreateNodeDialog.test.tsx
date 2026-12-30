import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { setLang } from '@/i18n';
import { ApiError } from '@/lib/api';
import { CreateNodeDialog } from './CreateNodeDialog';

const create = vi.hoisted(() => vi.fn());
vi.mock('@/api/nodes', () => ({
  useCreateNode: () => ({ mutateAsync: create }),
  useNodes: (enabled: boolean) => ({ data: enabled ? { items: [{ id: 'one', hostname: 'fi.example.com' }] } : undefined }),
}));

function fill(id: string, value: string) {
  fireEvent.change(document.getElementById('node-' + id)!, { target: { value } });
}
beforeEach(() => {
  localStorage.clear();
  setLang('en');
  create.mockReset();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <CreateNodeDialog open onOpenChange={vi.fn()} onCreated={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fill('name', 'Finland');
  fill('hostname', 'fi.example.com');
  fill('acme-email', 'test@example.com');
});

it('holds invalid IPv4 on step one and preserves the other fields', async () => {
  const user = userEvent.setup();
  fill('public-ip', '192.0.2.411');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByText(/Enter an IPv4/)).toBeVisible();
  expect(screen.getByDisplayValue('Finland')).toBeVisible();
  expect(create).not.toHaveBeenCalled();
  fill('public-ip', '192.0.2.1');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByRole('button', { name: 'Create server' })).toBeVisible();
});

it('separates a typo from a duplicate and links to the existing server', async () => {
  const user = userEvent.setup();
  fill('hostname', 'no-dot');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('dotted domain');
  fill('hostname', 'fi.example.com');
  create.mockRejectedValueOnce(new ApiError(409, 'conflict', 'server details'));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.click(await screen.findByRole('button', { name: 'Create server' }));
  expect(await screen.findByText('This hostname is already registered')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open server' })).toHaveAttribute('href', '/nodes/one');
  expect(screen.getByDisplayValue('test@example.com')).toBeVisible();
  fill('hostname', 'se.example.com');
  expect(screen.queryByText(/already registered/)).toBeNull();
});
