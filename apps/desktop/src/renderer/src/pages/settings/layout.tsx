import type { MessageKey } from '@shared/i18n'
import {
  ArrowLeftIcon,
  CableIcon,
  InfoIcon,
  LayoutListIcon,
  MailIcon,
  PaletteIcon,
  PanelTopIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UsersIcon
} from 'lucide-react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const WIDE_ROUTES = new Set(['/settings/smart-boards', '/settings/mcp'])

type NavItem = {
  to: string
  labelKey: MessageKey
  icon: React.ComponentType<{ className?: string }>
}

const NAV: NavItem[] = [
  { to: '/settings/ai', labelKey: 'settings.navAi', icon: SparklesIcon },
  { to: '/settings/mcp', labelKey: 'settings.navMcp', icon: CableIcon },
  { to: '/settings/accounts', labelKey: 'settings.navAccounts', icon: MailIcon },
  { to: '/settings/contacts', labelKey: 'settings.navContacts', icon: UsersIcon },
  { to: '/settings/smart-boards', labelKey: 'settings.navSmartBoards', icon: LayoutListIcon },
  { to: '/settings/sync', labelKey: 'settings.navSync', icon: RefreshCwIcon },
  { to: '/settings/permissions', labelKey: 'settings.navPermissions', icon: ShieldCheckIcon },
  { to: '/settings/menu-bar', labelKey: 'settings.navMenuBar', icon: PanelTopIcon },
  { to: '/settings/appearance', labelKey: 'settings.navAppearance', icon: PaletteIcon },
  { to: '/settings/about', labelKey: 'settings.navAbout', icon: InfoIcon }
]

export function SettingsLayout(): React.JSX.Element {
  const t = useT()
  const location = useLocation()
  const wide = WIDE_ROUTES.has(location.pathname)
  return (
    <div className="bg-surface relative flex h-svh flex-col overflow-hidden">
      <header className="drag flex h-11 shrink-0 items-center gap-2 border-b pr-3 pl-20">
        <Button asChild variant="ghost" size="sm" className="no-drag">
          <Link to="/">
            <ArrowLeftIcon />
            {t('common.back')}
          </Link>
        </Button>
        <h1 className="text-sm font-semibold">{t('settings.title')}</h1>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <nav
          aria-label={t('settings.sectionsAria')}
          className="drag w-52 shrink-0 border-r px-2 py-4"
        >
          <ul className="space-y-1">
            {NAV.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  className={({ isActive }) =>
                    cn(
                      'no-drag flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors',
                      isActive
                        ? 'bg-sidebar-active text-sidebar-accent-foreground font-semibold inset-ring-1 inset-ring-sidebar-active-border hover:bg-sidebar-active-hover'
                        : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground'
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <item.icon className={cn('size-4', isActive && 'text-sidebar-active-icon')} />
                      {t(item.labelKey)}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>

        <div className="relative min-w-0 flex-1 overflow-auto">
          <div className={cn('mx-auto w-full px-6 py-8', wide ? 'max-w-5xl' : 'max-w-xl')}>
            <Outlet />
          </div>
        </div>
      </div>
    </div>
  )
}
