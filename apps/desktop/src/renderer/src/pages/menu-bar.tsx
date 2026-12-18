import { summarizeMailSync } from '@shared/mail-sync-summary'
import { type Account, accountDisplayName, type Message } from '@shared/settings'
import {
  CircleAlertIcon,
  InboxIcon,
  MailIcon,
  PowerIcon,
  RefreshCwIcon,
  SettingsIcon,
  SquarePenIcon
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { APP_ICON_SOURCES } from '@/lib/app-icons'
import { useI18n } from '@/lib/i18n'
import { useMailSync } from '@/lib/mail-sync'
import { senderAvatarColor, senderInitials } from '@/lib/sender-grouping'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'

function formatMessageTime(dateMs: number, language: string): string {
  const date = new Date(dateMs)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) {
    return new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).format(date)
  }
  return new Intl.DateTimeFormat(
    language,
    date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { year: 'numeric', month: 'short', day: 'numeric' }
  ).format(date)
}

function MenuBarSkeleton({ label }: { label: string }): React.JSX.Element {
  return (
    <div className="space-y-1 px-1" role="status" aria-label={label}>
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="flex animate-pulse items-start gap-3 rounded-xl px-2.5 py-2.5">
          <span className="size-8 shrink-0 rounded-full bg-muted-foreground/15" />
          <span className="min-w-0 flex-1 space-y-2 pt-0.5">
            <span className="block h-2.5 w-24 rounded-full bg-muted-foreground/15" />
            <span className="block h-2.5 w-full rounded-full bg-muted-foreground/10" />
            <span className="block h-2 w-3/4 rounded-full bg-muted-foreground/10" />
          </span>
        </div>
      ))}
    </div>
  )
}

export function MenuBarPage(): React.JSX.Element {
  const { t, language, errorMessage } = useI18n()
  const { iconStyle } = useTheme()
  const syncSnapshot = useMailSync()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [messages, setMessages] = useState<Message[] | null>(null)
  const [unreadTotal, setUnreadTotal] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)

  const syncSummary = useMemo(
    () => summarizeMailSync(syncSnapshot?.accounts ?? [], 'inbox'),
    [syncSnapshot]
  )
  const busy = syncing || syncSummary.busy
  const accountNames = useMemo(
    () => new Map(accounts.map((account) => [account.id, accountDisplayName(account)])),
    [accounts]
  )

  const load = useCallback(async (): Promise<void> => {
    try {
      const [nextAccounts, nextMessages, counts] = await Promise.all([
        window.api.accounts.list(),
        window.api.messages.list({ inbox: true, unread: true, limit: 5 }),
        window.api.messages.counts()
      ])
      setAccounts(nextAccounts)
      setMessages(nextMessages)
      setUnreadTotal(counts.inboxUnreadTotal)
      setError(null)
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [errorMessage])

  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    const schedule = (): void => {
      if (disposed || timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        void load()
      }, 120)
    }
    const onFocus = (): void => {
      void load()
    }
    void load()
    const off = window.api.messages.onChanged(schedule)
    window.addEventListener('focus', onFocus)
    return () => {
      disposed = true
      off()
      window.removeEventListener('focus', onFocus)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [load])

  async function handleSync(): Promise<void> {
    if (busy) return
    setSyncing(true)
    setSyncError(null)
    try {
      const result = await window.api.sync.fetchAll()
      if (result.failed > 0) setSyncError(t('menuBar.syncFailed'))
      await load()
    } catch (err) {
      setSyncError(errorMessage(err))
    } finally {
      setSyncing(false)
    }
  }

  const syncIssue =
    Boolean(syncError) || syncSummary.issue === 'all' || syncSummary.issue === 'offline'
  const statusText = busy
    ? t('menuBar.syncing')
    : syncIssue
      ? t('menuBar.syncFailed')
      : t('nav.inbox')

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[14px] border border-black/10 bg-popover/[0.98] text-popover-foreground backdrop-blur-2xl dark:border-white/15">
      <header className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <img
            src={APP_ICON_SOURCES[iconStyle]}
            alt=""
            className="size-7 shrink-0 object-contain"
            draggable={false}
          />
          <div className="min-w-0">
            <div className="text-sm leading-none font-semibold">OpenMail</div>
            <div
              className={cn(
                'mt-1.5 truncate text-[11px] leading-none text-muted-foreground',
                syncIssue && 'text-destructive'
              )}
            >
              {statusText}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label={t('menuBar.compose')}
            title={t('menuBar.compose')}
            onClick={() => void window.api.menuBar.compose()}
            className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <SquarePenIcon className="size-4" />
          </button>
          <button
            type="button"
            aria-label={t('menuBar.sync')}
            title={t('menuBar.sync')}
            disabled={busy}
            onClick={() => void handleSync()}
            className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
          >
            <RefreshCwIcon className={cn('size-4', busy && 'motion-safe:animate-spin')} />
          </button>
        </div>
      </header>

      <div className="flex items-center justify-between px-4 pb-2">
        <span className="text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          {t('menuBar.recentUnread')}
        </span>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {t('menuBar.unreadCount', { count: unreadTotal })}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {messages === null && !error ? (
          <MenuBarSkeleton label={t('common.loading')} />
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center px-6 pb-8 text-center">
            <span className="grid size-10 place-items-center rounded-full bg-destructive/10 text-destructive">
              <CircleAlertIcon className="size-5" />
            </span>
            <p className="mt-3 text-sm font-medium">{t('menuBar.loadFailed')}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-3 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {t('common.retry')}
            </button>
          </div>
        ) : messages && messages.length > 0 ? (
          <ul className="space-y-0.5">
            {messages.map((message) => {
              const sender =
                message.from?.name?.trim() || message.from?.address || t('inbox.unknownSender')
              const address = message.from?.address ?? sender
              const subject = message.subject?.trim() || t('inbox.noSubject')
              const preview = message.aiSummary?.trim() || message.snippet?.trim() || ''
              const accountLabel =
                accounts.length > 1 ? accountNames.get(message.accountId) : undefined
              const initials = senderInitials(message.from?.name ?? '', address) || '?'
              return (
                <li key={`${message.accountId}:${message.uidValidity}:${message.uid}`}>
                  <button
                    type="button"
                    onClick={() =>
                      void window.api.menuBar.open({
                        path: '/mail/inbox',
                        message: {
                          accountId: message.accountId,
                          uid: message.uid,
                          uidValidity: message.uidValidity
                        }
                      })
                    }
                    className="group flex w-full items-start gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors hover:bg-accent/75 focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                  >
                    <span
                      className="relative mt-0.5 grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-white"
                      style={{ backgroundColor: senderAvatarColor(address) }}
                      aria-hidden="true"
                    >
                      {initials}
                      <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-popover bg-[#0a84ff]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-semibold">{sender}</span>
                        {accountLabel && (
                          <span className="truncate text-[10px] text-muted-foreground">
                            {accountLabel}
                          </span>
                        )}
                        <span className="ml-auto shrink-0 pl-2 text-[11px] tabular-nums text-muted-foreground">
                          {formatMessageTime(message.date, language)}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-[13px] font-medium">
                        {subject}
                      </span>
                      {preview && (
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {preview}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="flex h-full flex-col items-center justify-center px-6 pb-8 text-center">
            <span className="grid size-11 place-items-center rounded-full bg-muted text-muted-foreground">
              {accounts.length === 0 ? (
                <MailIcon className="size-5" />
              ) : (
                <InboxIcon className="size-5" />
              )}
            </span>
            <p className="mt-3 text-sm font-semibold">
              {t(accounts.length === 0 ? 'menuBar.noAccountsTitle' : 'menuBar.emptyTitle')}
            </p>
            <p className="mt-1 max-w-[240px] text-xs leading-relaxed text-muted-foreground">
              {t(accounts.length === 0 ? 'menuBar.noAccountsBody' : 'menuBar.emptyBody')}
            </p>
          </div>
        )}
      </div>

      <footer className="flex items-center gap-1 border-t bg-background/35 px-2 py-2">
        <button
          type="button"
          onClick={() => void window.api.menuBar.open({ path: '/mail/inbox' })}
          className="flex h-8 flex-1 items-center gap-2 rounded-lg px-2.5 text-[13px] font-medium transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <InboxIcon className="size-4 text-muted-foreground" />
          {t('menuBar.openInbox')}
        </button>
        <button
          type="button"
          aria-label={t('menuBar.settings')}
          title={t('menuBar.settings')}
          onClick={() => void window.api.menuBar.open({ path: '/settings/menu-bar' })}
          className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <SettingsIcon className="size-4" />
        </button>
        <button
          type="button"
          aria-label={t('menuBar.quit')}
          title={t('menuBar.quit')}
          onClick={() => void window.api.menuBar.quit()}
          className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <PowerIcon className="size-4" />
        </button>
      </footer>
    </div>
  )
}
