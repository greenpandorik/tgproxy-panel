import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { setLang } from '@/i18n';
import { MobileNav } from './MobileNav';

it('keeps four primary destinations, marks a child and opens More', async () => {
  setLang('en');
  const more = vi.fn();
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/nodes/one']}>
      <MobileNav open={false} onMore={more} />
    </MemoryRouter>,
  );
  const links = screen.getAllByRole('link');
  expect(links.map((link) => link.getAttribute('href'))).toEqual(['/', '/nodes', '/users', '/monitoring']);
  expect(links[1]).toHaveAttribute('aria-current', 'page');
  await user.click(links[2]);
  expect(links[2]).toHaveAttribute('aria-current', 'page');
  expect(links[1]).not.toHaveAttribute('aria-current');
  await user.click(screen.getByRole('button', { name: 'More' }));
  expect(more).toHaveBeenCalledOnce();
});
