import { Languages, LogOut, Moon, Search, ShieldCheck, SlidersHorizontal, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { useAuth } from '@/auth/AuthProvider';
import { DEFAULT_PANEL_NAME } from '@/components/brand/brand';
import { Logo } from '@/components/brand/Logo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Lang } from '@/i18n';
import { setLang } from '@/i18n';
import { cn } from '@/lib/utils';
import { useTheme } from '@/theme/ThemeProvider';

import { StatusChips, StatusMenuRows } from './StatusChips';

const ROLE_KEY: Record<string, string> = {
  owner: 'common.role_owner',
  admin: 'common.role_admin',
  viewer: 'common.role_viewer',
};

/** One square in the header's control row. The chips next to it carry the same height and radius. */
const SQUARE = 'size-11 rounded-control text-mute hover:text-foreground pointer-coarse:size-11';

function HeaderButton({
  label,
  onClick,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClick}
            aria-label={label}
            className={cn(SQUARE, className)}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

interface TopbarProps {
  onOpenCommand: () => void;
}

export function Topbar({ onOpenCommand }: TopbarProps) {
  const { t, i18n } = useTranslation();
  const { theme, toggleTheme, branding } = useTheme();
  const { user, logout } = useAuth();
  const logo = (theme === 'dark' && branding?.logo_dark_url) || branding?.logo_url;
  const navigate = useNavigate();
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const lang = (i18n.language?.startsWith('en') ? 'en' : 'ru') as Lang;

  return (
    <header className="flex min-h-14 shrink-0 items-center gap-1 border-b border-hairline px-3 sm:gap-2 sm:px-6 lg:min-h-[68px] xl:px-9">
      <div className="flex min-w-0 flex-1 items-center gap-2 pl-1 lg:hidden">
        {logo ? <img src={logo} className="size-6 shrink-0 object-contain" alt="" /> : <Logo size={24} />}
        <span className="truncate text-base font-semibold tracking-tight">{branding?.panel_name || DEFAULT_PANEL_NAME}</span>
      </div>
      <button
        type="button"
        className="flex size-11 shrink-0 items-center justify-center gap-2.5 rounded-control text-body text-mute hover:text-foreground lg:mr-auto lg:w-auto"
        aria-label={`${t('shell.command_placeholder')} (${isMac ? '⌘K' : 'Ctrl K'})`}
        onClick={onOpenCommand}
      >
        <Search className="size-[18px]" />
        <span className="hidden lg:block">{t('refresh.search')}</span>
        <kbd className="hidden rounded border border-hairline-strong bg-surface px-1.5 py-0.5 text-micro lg:inline">
          {isMac ? '⌘ K' : 'Ctrl K'}
        </kbd>
      </button>
      <StatusChips compact className="hidden lg:flex" />
      <HeaderButton label={t('common.theme')} onClick={toggleTheme}>
        {theme === 'dark' ? <Sun /> : <Moon />}
      </HeaderButton>

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" variant="ghost" size="sm" className="h-11 min-w-11 gap-2 rounded-control px-1.5 sm:px-2" />
          }
        >
          <span className="flex size-8 items-center justify-center rounded-pill bg-primary/15 text-label text-brand-ink font-medium">
            {(user?.username ?? '?').charAt(0).toUpperCase()}
          </span>
          <span className="hidden max-w-28 truncate sm:inline" title={user?.username}>
            {user?.username}
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <div>
            <StatusMenuRows />
            <DropdownMenuSeparator />
          </div>
          <DropdownMenuGroup>
            <DropdownMenuLabel className="flex items-center justify-between gap-2">
              <span className="truncate" title={user?.username}>
                {user?.username}
              </span>
              {user && <Badge>{t(ROLE_KEY[user.role] ?? 'common.role_viewer')}</Badge>}
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setLang(lang === 'en' ? 'ru' : 'en')}>
            <Languages />
            {t('common.language')} · {lang === 'en' ? 'Русский' : 'English'}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => navigate('/settings?section=security')}>
            <ShieldCheck />
            {t('workspace.settings_security')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => navigate('/settings?section=preferences')}>
            <SlidersHorizontal />
            {t('workspace.settings_preferences')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => void logout()}>
            <LogOut />
            {t('nav.logout')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
