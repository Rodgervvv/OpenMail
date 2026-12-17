import { type Account, isMailView } from '@shared/settings'
import { SMART_BOARD_IDS, SMART_BOARDS } from '@shared/smart-boards'
import { useEffect, useRef, useState } from 'react'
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
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LanguageProvider, useI18n } from '@/lib/i18n'
import { ThemeProvider } from '@/lib/theme'
import { InboxPage } from '@/pages/inbox'
import { SettingsAboutPage } from '@/pages/settings/about'
import { SettingsAccountsPage } from '@/pages/settings/accounts'
import { SettingsAiPage } from '@/pages/settings/ai'
import { SettingsAppearancePage } from '@/pages/settings/appearance'
import { SettingsCategoriesPage } from '@/pages/settings/categories'
import { SettingsContactsPage } from '@/pages/settings/contacts'
import { SettingsLayout } from '@/pages/settings/layout'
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
      void Promise.all([window.api.settings.get(), window.api.smartBoards.settings()])
        .then(([settings, boards]) => {
          if (cancelled) return
          const paths = [
            ...SMART_BOARD_IDS.filter((id) => boards[id].enabled).map(
              (id) => SMART_BOARDS[id].path
            ),
            ...settings.categories.map((category) => `/category/${category.id}`)
          ]
          if (settings.allowUncategorized) paths.push('/others')
          targetsRef.current = paths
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

function AppShell(): React.JSX.Element {
  const [newMailOpen, setNewMailOpen] = useState(false)
  const { t } = useI18n()
  return (
    <HashRouter>
      <GlobalShortcuts onNewMail={() => setNewMailOpen(true)} />
      <NewMailDialog open={newMailOpen} onOpenChange={setNewMailOpen} />
      <Routes>
        <Route path="/settings" element={<SettingsLayout />}>
          <Route index element={<Navigate to="ai" replace />} />
          <Route path="ai" element={<SettingsAiPage />} />
          <Route path="accounts" element={<SettingsAccountsPage />} />
          <Route path="contacts" element={<SettingsContactsPage />} />
          <Route path="categories" element={<SettingsCategoriesPage />} />
          <Route path="smart-boards" element={<SettingsSmartBoardsPage />} />
          <Route path="sync" element={<SettingsSyncPage />} />
          <Route path="appearance" element={<SettingsAppearancePage />} />
          <Route path="about" element={<SettingsAboutPage />} />
        </Route>
        <Route element={<MainLayout />}>
          <Route path="/" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/mail/:folder" element={<MailPage />} />
          <Route path="/mail/:accountId/:folder" element={<MailPage accountScoped />} />
          {SMART_BOARD_IDS.map((id) => (
            <Route key={id} path={SMART_BOARDS[id].path} element={<SmartBoardPage board={id} />} />
          ))}
          <Route
            path="/needs-reply"
            element={<Navigate to={SMART_BOARDS.pending.path} replace />}
          />
          <Route path="/others" element={<InboxPage otherScoped />} />
          <Route path="/completed" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/completed/:accountId" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/archive" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/archive/:accountId" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/inbox/:accountId" element={<Navigate to="/mail/inbox" replace />} />
          <Route path="/category/:id" element={<InboxPage categoryScoped />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster
        position="bottom-right"
        richColors
        closeButton
        containerAriaLabel={t('notifications.aria')}
      />
    </HashRouter>
  )
}

function App(): React.JSX.Element {
  return (
    <ThemeProvider>
      <LanguageProvider>
        <AppShell />
      </LanguageProvider>
    </ThemeProvider>
  )
}

export { App }
export default App
