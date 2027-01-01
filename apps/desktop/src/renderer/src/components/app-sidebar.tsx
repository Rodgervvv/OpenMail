import {
  type Account,
  accountDisplayName,
  MAIL_VIEWS,
  type Mailbox,
  type MessageCounts,
  type UpdateState
} from '@shared/settings'
import { smartBoardPath } from '@shared/smart-boards'
import {
  DownloadIcon,
  FileTextIcon,
  FlagIcon,
  FolderIcon,
  InboxIcon,
  Loader2Icon,
  MailOpenIcon,
  PenSquareIcon,
  RefreshCwIcon,
  SendIcon,
  SettingsIcon
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ComposeDialog } from '@/components/compose-dialog'
import { MailSyncControl } from '@/components/mail-sync-control'
import { Button } from '@/components/ui/button'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem
} from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useDelayedPending } from '@/hooks/use-delayed-pending'
import { useSmartBoardQuery } from '@/hooks/use-smart-board-query'
import { APP_ICON_SOURCES } from '@/lib/app-icons'
import { useI18n } from '@/lib/i18n'
import { mailViewCount, nativeMailboxCount } from '@/lib/mail-counts'
import { mailboxDisplayName } from '@/lib/mailbox-display'
import { notify } from '@/lib/notifications'
import { smartBoardIconComponent, smartBoardTitle } from '@/lib/smart-board-display'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'

const EMPTY_COUNTS: MessageCounts = {
  inboxUnread: {},
  inboxUnreadTotal: 0,
  categoryUnread: {},
  categoryTotal: {},
  otherUnread: 0,
  otherTotal: 0,
  archiveUnread: {},
  archiveUnreadTotal: 0,
  completedRecent: {},
  completedRecentTotal: 0,
  importantUnread: 0,
  needsReplyTotal: 0,
  needsReplyUnread: 0,
  verificationUnread: 0,
  flagged: {},
  flaggedTotal: 0,
  drafts: {},
  draftsTotal: 0,
  sent: {},
  sentTotal: 0
}

const MAIL_VIEW_ICONS = {
  inbox: InboxIcon,
  unread: MailOpenIcon,
  flagged: FlagIcon,
  drafts: FileTextIcon,
  sent: SendIcon
}

function nativeMailboxIcon(mailbox: Mailbox): typeof InboxIcon {
  if (mailbox.path.toUpperCase() === 'INBOX' || mailbox.specialUse === '\\Inbox') return InboxIcon
  if (mailbox.specialUse === '\\Sent') return SendIcon
  if (mailbox.specialUse === '\\Drafts') return FileTextIcon
  if (mailbox.specialUse === '\\Flagged') return FlagIcon
  return FolderIcon
}

function CountBadge({ count }: { count: number }): React.JSX.Element | null {
  if (count <= 0) return null
  return <SidebarMenuBadge>{count}</SidebarMenuBadge>
}

export function AppSidebar(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const { iconStyle } = useTheme()
  const location = useLocation()
  const pathname = location.pathname
  const [, mailRoute, scope, view] = pathname.split('/')
  const showGlobalIssues =
    mailRoute === 'mail' && (Boolean(view) || scope === 'sent' || scope === 'drafts')
  const [accounts, setAccounts] = useState<Account[]>([])
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  const [counts, setCounts] = useState<MessageCounts>(EMPTY_COUNTS)
  const { value: boards } = useSmartBoardQuery(window.api.smartBoards.overview, 60_000)
  const enabledBoards = (boards ?? [])
    .filter((board) => board.enabled)
    .sort((left, right) => left.position - right.position)
  const [composeOpen, setComposeOpen] = useState(false)
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle' })
  const [installing, setInstalling] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [scrollUnderFooter, setScrollUnderFooter] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const showFetching = useDelayedPending(fetching)

  /**
   * Pull new mail from every account in one go. Results land through the
   * regular `messages:changed` path, so lists and badges refresh on their own.
   */
  async function handleFetchAll(): Promise<void> {
    if (fetching) return
    setFetching(true)
    try {
      await window.api.sync.fetchAll()
    } catch (err) {
      notify.failed(errorMessage(err))
    } finally {
      setFetching(false)
    }
  }

  useEffect(() => {
    window.api.accounts.list().then(setAccounts)
  }, [])

  useEffect(() => {
    let disposed = false
    const refresh = (): void => {
      window.api.mailboxes.list().then((list) => {
        if (!disposed) setMailboxes(list)
      })
    }
    refresh()
    const off = window.api.messages.onChanged(refresh)
    return () => {
      disposed = true
      off()
    }
  }, [])

  useEffect(() => {
    let timer: number | null = null
    let disposed = false
    let reading = false
    let dirty = false
    async function refreshCounts(): Promise<void> {
      reading = true
      try {
        const counts = await window.api.messages.counts()
        if (!disposed) setCounts(counts)
      } catch (err) {
        console.error('[mail] counts failed:', err)
      } finally {
        reading = false
        if (dirty && !disposed) schedule()
      }
    }
    function schedule(): void {
      dirty = true
      if (timer !== null || reading) return
      timer = window.setTimeout(() => {
        timer = null
        dirty = false
        void refreshCounts()
      }, 120)
    }
    const off = window.api.messages.onChanged(schedule)
    void refreshCounts()
    return () => {
      disposed = true
      off()
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    window.api.app.getUpdateState().then(setUpdateState)
    return window.api.app.onUpdateState(setUpdateState)
  }, [])

  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    const root = scroller.closest<HTMLElement>('[data-slot="sidebar"]')
    const clearance =
      Number.parseFloat(
        getComputedStyle(root ?? scroller).getPropertyValue('--sidebar-content-clearance')
      ) || 0
    const update = (): void => {
      // Last row clears the fade zone by the CSS clearance at max scroll; blur only while
      // actual list content still reaches into the zone above the footer.
      const active = scroller.scrollTop < scroller.scrollHeight - scroller.clientHeight - clearance
      setScrollUnderFooter((previous) => (previous === active ? previous : active))
    }
    update()
    scroller.addEventListener('scroll', update, { passive: true })
    const resizeObserver = new ResizeObserver(update)
    resizeObserver.observe(scroller)
    const mutationObserver = new MutationObserver(update)
    mutationObserver.observe(root ?? scroller, {
      attributeFilter: ['data-update-available'],
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true
    })
    return () => {
      scroller.removeEventListener('scroll', update)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
    }
  }, [])

  function handleInstallUpdate(): void {
    setInstalling(true)
    window.api.app.quitAndInstall().catch((err) => {
      console.error('[auto-updater] quitAndInstall failed:', err)
      setInstalling(false)
    })
  }

  return (
    <Sidebar
      collapsible="none"
      className="app-sidebar w-full"
      data-scroll-under={scrollUnderFooter}
      data-update-available={updateState.status === 'downloaded'}
    >
      <SidebarHeader className="drag h-10 p-0" />
      <SidebarContent ref={scrollRef} className="app-sidebar-scroll no-drag">
        <SidebarGroup className="pb-0">
          <SidebarGroupContent className="space-y-2">
            <div className="no-drag flex items-center gap-2.5 px-2 pb-1">
              <img
                src={APP_ICON_SOURCES[iconStyle]}
                alt=""
                className="size-7 object-contain"
                draggable={false}
              />
              <span className="text-sm font-semibold tracking-tight">OpenMail</span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setComposeOpen(true)}
              className="no-drag w-full justify-start gap-2"
            >
              <PenSquareIcon />
              <span>{t('nav.newMessage')}</span>
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleFetchAll}
                  disabled={fetching || accounts.length === 0}
                  className="no-drag w-full justify-start gap-2 text-muted-foreground"
                  aria-label={t('nav.fetchAll')}
                >
                  {showFetching ? (
                    <Loader2Icon className="motion-safe:animate-spin" />
                  ) : (
                    <RefreshCwIcon />
                  )}
                  <span>{showFetching ? t('nav.fetchingAll') : t('nav.fetchAll')}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{t('nav.fetchAllHint')}</TooltipContent>
            </Tooltip>
            {showGlobalIssues && (
              <MailSyncControl folder="inbox" hasAccounts={accounts.length > 0} issuesOnly />
            )}
          </SidebarGroupContent>
        </SidebarGroup>

        {boards && enabledBoards.length > 0 && (
          <SidebarGroup className="pb-0">
            <SidebarGroupLabel>{t('settings.navSmartBoards')}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {enabledBoards.map((board) => {
                  const path = smartBoardPath(board.id)
                  const title = smartBoardTitle(board, t)
                  const Icon = smartBoardIconComponent(board.icon)
                  const { total, newCount } = board
                  const count = newCount || total
                  return (
                    <SidebarMenuItem key={board.id}>
                      <SidebarMenuButton asChild className="no-drag" isActive={pathname === path}>
                        <Link to={path}>
                          <Icon />
                          <span>{title}</span>
                        </Link>
                      </SidebarMenuButton>
                      {count > 0 && (
                        <SidebarMenuBadge
                          className={cn(
                            newCount
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-muted text-muted-foreground'
                          )}
                          aria-label={t(newCount ? 'boards.newCount' : 'boards.openCount', {
                            count
                          })}
                          data-new={newCount > 0}
                        >
                          {count}
                        </SidebarMenuBadge>
                      )}
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        <SidebarGroup>
          <SidebarGroupLabel>{t('nav.mailboxes')}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {MAIL_VIEWS.map((view) => {
                const path = `/mail/${view.id}`
                const Icon = MAIL_VIEW_ICONS[view.id]
                return (
                  <SidebarMenuItem key={view.id}>
                    <SidebarMenuButton
                      asChild
                      className="no-drag"
                      isActive={location.pathname === path}
                    >
                      <Link to={path}>
                        <Icon />
                        <span>{t(view.allLabelKey)}</span>
                      </Link>
                    </SidebarMenuButton>
                    <CountBadge count={mailViewCount(view.id, null, counts)} />
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {accounts.map((account) => {
          const accountMailboxes = mailboxes
            .filter((mailbox) => mailbox.accountId === account.id)
            .sort((left, right) => left.position - right.position)
          return (
            <SidebarGroup key={account.id}>
              <SidebarGroupLabel>{accountDisplayName(account)}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {accountMailboxes.length > 0
                    ? accountMailboxes.map((mailbox) => {
                        const path = `/mailbox/${account.id}/${encodeURIComponent(mailbox.path)}`
                        const Icon = nativeMailboxIcon(mailbox)
                        const label = mailboxDisplayName(mailbox, t)
                        return (
                          <SidebarMenuItem key={mailbox.path}>
                            <SidebarMenuButton
                              asChild
                              className="no-drag"
                              isActive={location.pathname === path}
                            >
                              <Link to={path} title={mailbox.path}>
                                <Icon />
                                <span>{label}</span>
                              </Link>
                            </SidebarMenuButton>
                            <CountBadge count={nativeMailboxCount(mailbox, account.id, counts)} />
                          </SidebarMenuItem>
                        )
                      })
                    : MAIL_VIEWS.map((view) => {
                        const path = `/mail/${account.id}/${view.id}`
                        const Icon = MAIL_VIEW_ICONS[view.id]
                        return (
                          <SidebarMenuItem key={view.id}>
                            <SidebarMenuButton
                              asChild
                              className="no-drag"
                              isActive={location.pathname === path}
                            >
                              <Link to={path}>
                                <Icon />
                                <span>{t(view.labelKey)}</span>
                              </Link>
                            </SidebarMenuButton>
                            <CountBadge count={mailViewCount(view.id, account.id, counts)} />
                          </SidebarMenuItem>
                        )
                      })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )
        })}
      </SidebarContent>
      <SidebarFooter className="app-sidebar-footer">
        {updateState.status === 'downloaded' && (
          <div className="no-drag px-2 pb-1">
            <Button
              type="button"
              size="sm"
              onClick={handleInstallUpdate}
              disabled={installing}
              className="w-full justify-start gap-2"
            >
              <DownloadIcon />
              <span>
                {installing
                  ? t('nav.restarting')
                  : updateState.version
                    ? t('nav.updateTo', { version: updateState.version })
                    : t('nav.updateNow')}
              </span>
            </Button>
          </div>
        )}
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              asChild
              className="no-drag"
              isActive={location.pathname.startsWith('/settings')}
            >
              <Link to="/settings">
                <SettingsIcon />
                <span>{t('nav.settings')}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <ComposeDialog
        open={composeOpen}
        onOpenChange={setComposeOpen}
        mode="new"
        accounts={accounts}
        defaultAccountId={accounts[0]?.id}
      />
    </Sidebar>
  )
}
