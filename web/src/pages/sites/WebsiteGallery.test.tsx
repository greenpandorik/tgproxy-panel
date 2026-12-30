import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { setLang } from '@/i18n';
import { WebsiteGallery } from './WebsiteGallery';
import type { SiteTemplate } from '@/api/types';

it('keeps the affected site usable when its cover fails, preserving the other covers', () => {
  setLang('en');
  const sites = ['orbitcdn', 'frame'].map(
    (name) => ({ id: name, name, is_preset: true, screenshot_url: `/websites/${name}.png` }) as SiteTemplate,
  );
  const preview = vi.fn();
  const view = render(<WebsiteGallery websites={sites} onPreview={preview} />);
  fireEvent.error(view.container.querySelector('img')!);
  fireEvent.click(screen.getByText('Preview unavailable'));
  expect(preview).toHaveBeenCalledWith(sites[0]);
  expect(view.container.querySelectorAll('img')).toHaveLength(1);
  expect(view.container.querySelector('img')).toHaveAttribute('src', '/websites/frame.png');
});
