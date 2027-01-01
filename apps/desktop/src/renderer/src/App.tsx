import { type Account, type AppNavigation, isMailView } from '@shared/settings'
import { categoryBoardId, smartBoardPath } from '@shared/smart-boards'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  HashRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams
} from 'react-router-dom'

import { ComposeDialog } from '@/components/compose-dialog'
import { MainLayout } from '@/components/main-layout'
import { PermissionProvider } from '@/components/permission-center'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LanguageProvider, useI18n } from '@/lib/i18n'
import { MailSyncProvider } from '@/lib/mail-sync'
import { notify } from '@/lib/notifications'
import { ThemeProvider } from '@/lib/theme'
import { InboxPage } from '@/pages/inbox'
import { MenuBarPage } from '@/pages/menu-bar'
import { SettingsAboutPage } from '@/pages/settings/about'
import { SettingsAccountsPage } from '@/pages/settings/accounts'
import { SettingsAiPage } from '@/pages/settings/ai'
import { SettingsAppearancePage } from '@/pages/settings/appearance'
import { SettingsContactsPage } from '@/pages/settings/contacts'
import { SettingsLayout } from '@/pages/settings/layout'
import { SettingsMcpPage } from '@/pages/settings/mcp'
import { SettingsMenuBarPage } from '@/pages/settings/menu-bar'
import { SettingsPermissionsPage } from '@/pages/settings/permissions'
import { SettingsSmartBoardsPage } from '@/pages/settings/smart-boards'
import { SettingsSyncPage } from '@/pages/settings/sync'
import { SmartBoardPage } from '@/pages/smart-board'

function GlobalShortcuts({ onNewMail }: { onNewMail: () => void }): null {
  const navigate = useNavigate()
  const location = useLocation()
  const pathname = location.pathname
  const targetsRef = useRef<string[]>([])

  useEffect(() => {
    void pathname
    let cancelled = false
    function refreshTargets(): void {
      void window.api.smartBoards
        .settings()
        .then((boards) => {
          if (cancelled) return
          targetsRef.current = boards
            .filter((board) => board.enabled)
            .sort((left, right) => left.position - right.position)
            .map((board) => smartBoardPath(board.id))
        })
        .catch(() => {})
    }
    refreshTargets()
    const off = window.api.smartBoards.onChanged(refreshTargets)
    return () => {
      cancelled = true
      off()
    }
  }, [pathname])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (!(event.metaKey || event.ctrlKey)) return
      if (event.altKey) return
      if (event.key === ',' && !event.shiftKey) {
        event.preventDefault()
        navigate('/settings')
        return
      }
      if (event.key.toLowerCase() === 'n' && !event.shiftKey) {
        event.preventDefault()
        onNewMail()
        return
      }
      if (!event.shiftKey && /^[0-9]$/.test(event.key)) {
        if (event.key === '0') {
          event.preventDefault()
          navigate('/mail/inbox')
          return
        }
        const index = Number(event.key) - 1
        const path = targetsRef.current[index]
        if (path) {
          event.preventDefault()
          navigate(path)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [navigate, onNewMail])
  return null
}

function messageSearch(message: NonNullable<AppNavigation['message']>): string {
  const params = new URLSearchParams({
    messageAccount: message.accountId,
    messageUid: String(message.uid),
    messageUidValidity: String(message.uidValidity)
  })
  return params.toString()
}

function AppEvents({ onNewMail }: { onNewMail: () => void }): null {
  const navigate = useNavigate()
  useEffect(
    () =>
      window.api.app.onNavigate((target) => {
        if (target.command === 'compose') onNewMail()
        if (target.message) {
          navigate({ pathname: target.path, search: `?${messageSearch(target.message)}` })
        } else {
          navigate(target.path)
        }
      }),
    [navigate, onNewMail]
  )
  return null
}

function AppRouteIntent({ onNewMail }: { onNewMail: () => void }): null {
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('compose') !== '1') return
    onNewMail()
    params.delete('compose')
    const search = params.toString()
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '' }, { replace: true })
  }, [location.pathname, location.search, navigate, onNewMail])
  return null
}

function NewMailDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element | null {
  const [accounts, setAccounts] = useState<Account[]>([])
  useEffect(() => {
    if (!open) return
    let cancelled = false
    window.api.accounts.list().then((list) => {
      if (!cancelled) setAccounts(list)
    })
    return () => {
      cancelled = true
    }
  }, [open])
  if (!open) return null
  return (
    <TooltipProvider delayDuration={0}>
      <ComposeDialog
        open={open}
        onOpenChange={onOpenChange}
        mode="new"
        source={null}
        accounts={accounts}
        defaultAccountId={accounts[0]?.id}
      />
    </TooltipProvider>
  )
}

function MailPage({ accountScoped = false }: { accountScoped?: boolean }): React.JSX.Element {
  const { folder } = useParams<{ folder?: string }>()
  if (!isMailView(folder)) return <Navigate to="/mail/inbox" replace />
  return <InboxPage mailScoped accountScoped={accountScoped} mailView={folder} />
}

function NativeMailboxPage(): React.JSX.Element {
  const { accountId, path } = useParams<{ accountId?: string; path?: string }>()
  if (!accountId || !path) return <Navigate to="/mail/inbox" replace />
  return <InboxPage key={`${accountId}:${path}`} mailScoped accountScoped mailboxPath={path} />
}

function SmartBoardRoute(): React.JSX.Element {
  const { boardId } = useParams<{ boardId: string }>()
  if (!boardId) return <Navigate to="/mail/inbox" replace />
  return <SmartBoardPage board={decodeURIComponent(boardId)} />
}

function LegacyCategoryRoute(): React.JSX.Element {
  const { id } = useParams<{ id: string }>()
  return <Navigate to={smartBoardPath(categoryBoardId(id ?? ''))} replace />
}

function MainApplication(): React.JSX.Element {
  const [newMailOpen, setNewMailOpen] = useState(false)
  const openNewMail = useCallback(() => setNewMailOpen(true), [])
  const { t, errorMessage } = useI18n()
  useEffect(() => {
    let timer: number | undefined
    const arrivals = new Set<string>()
    const off = window.api.messages.onChanged((change) => {
      if (change.folder !== 'inbox' || !change.accountId || !change.received?.length) return
      for (const ref of change.received)
        arrivals.add(JSON.stringify([change.accountId, ref.uidValidity, ref.uid]))
      if (timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        if (arrivals.size)
          notify.info(t('nav.fetchDone', { count: arrivals.size }), { id: 'new-mail-arrivals' })
        arrivals.clear()
      }, 700)
    })
    return () => {
      off()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [t])
  useEffect(
    () =>
      window.api.messages.onMoveFailed((failure) => {
        notify.failed(t('inbox.toastMoveFailed'), {
          id: `mail-move-${failure.mode}-${failure.id}`,
          description: t('inbox.toastMessageCount', { count: failure.entries.length }),
          action:
            failure.retryable.length > 0
              ? {
                  label: t('common.retry'),
                  onClick: () => {
                    const messages = failure.retryable.map(({ accountId, uid }) => ({
                      accountId,
                      uid
                    }))
                    const retry =
                      failure.mode === 'archive'
                        ? window.api.messages.archive(messages)
                        : window.api.messages.unarchive(messages)
                    retry.catch((error) => notify.failed(errorMessage(error)))
                  }
                }
              : undefined
        })
      }),
    [errorMessage, t]
  )
  return (
    <PermissionProvider>
      <GlobalShortcuts onNewMail={openNewMail} />
      <AppEvents onNewMail={openNewMail} />
      <AppRouteIntent onNewMail={openNewMail} />
      <NewMailDialog open={newMailOpen} onOpenChange={setNewMailOpen} />
      <Routes>
        <Route path="/settings" element={<SettingsLayout />}>
          <Route index element={<Navigate to="ai" replace />} />
          <Route path="ai" element={<SettingsAiPage />} />
          <Route path="mcp" element={<SettingsMcpPage />} />
          <Route path="accounts" element={<SettingsAccountsPage />} />
          <Route path="contacts" element={<SettingsContactsPage />} />
          <Route path="categories" element={<Navigate to="/settings/smart-boards" replace />} />
          <Route path="smart-boards" element={<SettingsSmartBoardsPage />} />
          <Route path="sync" element={<SettingsSyncPage />} />
          <Route path="permissions" element={<SettingsPermissionsPage />} />
          <Route path="menu-bar" element={<SettingsMenuBarPage />} />
          <Route path="appearance" element={<SettingsAppearancePage />} />
          <Route path="about" element={<SettingsAboutPage />} />
        </Route>
        <Route element={<MainLayout />}>
          <Route path="/" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/mail/:folder" element={<MailPage />} />
          <Route path="/mail/:accountId/:folder" element={<MailPage accountScoped />} />
          <Route path="/mailbox/:accountId/:path" element={<NativeMailboxPage />} />
          <Route path="/boards/:boardId" element={<SmartBoardRoute />} />
          <Route path="/important" element={<Navigate to="/boards/important" replace />} />
          <Route path="/award" element={<Navigate to="/boards/important" replace />} />
          <Route path="/boards/award" element={<Navigate to="/boards/important" replace />} />
          <Route path="/pending" element={<Navigate to="/boards/pending" replace />} />
          <Route path="/verification" element={<Navigate to="/boards/verification" replace />} />
          <Route path="/needs-reply" element={<Navigate to="/boards/pending" replace />} />
          <Route path="/others" element={<InboxPage otherScoped />} />
          <Route path="/completed" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/completed/:accountId" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/archive" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/archive/:accountId" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/inbox/:accountId" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/category/:id" element={<LegacyCategoryRoute />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster
        position="bottom-right"
        richColors
        closeButton
        containerAriaLabel={t('notifications.aria')}
      />
    </PermissionProvider>
  )
}

function AppRoutes(): React.JSX.Element {
  const location = useLocation()
  if (location.pathname === '/menu-bar') return <MenuBarPage />
  return <MainApplication />
}

function AppShell(): React.JSX.Element {
  return (
    <HashRouter>
      <AppRoutes />
    </HashRouter>
  )
}

function App(): React.JSX.Element {
  return (
    <ThemeProvider>
      <LanguageProvider>
        <MailSyncProvider>
          <AppShell />
        </MailSyncProvider>
      </LanguageProvider>
    </ThemeProvider>
  )
}

export { App }
export default App
