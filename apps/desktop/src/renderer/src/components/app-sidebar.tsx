import {
  type Account,
  accountDisplayName,
  CATEGORY_COUNT_MODE_DEFAULT,
  type Category,
  type CategoryCountMode,
  MAIL_VIEWS,
  type MailView,
  type MessageCounts,
  type UpdateState
} from '@shared/settings'
import { SMART_BOARD_IDS, SMART_BOARDS } from '@shared/smart-boards'
import {
  DownloadIcon,
  FileTextIcon,
  FlagIcon,
  InboxIcon,
  Loader2Icon,
  MailOpenIcon,
  PenSquareIcon,
  RefreshCwIcon,
  SendIcon,
  SettingsIcon,
  TagIcon
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { toast } from 'sonner'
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
import { categoryIconComponent } from '@/lib/category-icon'
import { useI18n } from '@/lib/i18n'
import { SMART_BOARD_ICONS } from '@/lib/smart-board-display'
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

function mailViewCount(view: MailView, accountId: string | null, counts: MessageCounts): number {
  if (view === 'inbox' || view === 'unread') {
    return accountId ? (counts.inboxUnread[accountId] ?? 0) : counts.inboxUnreadTotal
  }
  if (view === 'flagged') {
    return accountId ? (counts.flagged[accountId] ?? 0) : counts.flaggedTotal
  }
  if (view === 'drafts') {
    return accountId ? (counts.drafts[accountId] ?? 0) : counts.draftsTotal
  }
  // Sent is usually a large historical list; a badge adds noise instead of
  // information, so keep it count-free.
  return 0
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
  const [categories, setCategories] = useState<Category[]>([])
  const [allowUncategorized, setAllowUncategorized] = useState(true)
  const [uncategorizedCountMode, setUncategorizedCountMode] = useState<CategoryCountMode>(
    CATEGORY_COUNT_MODE_DEFAULT
  )
  const [counts, setCounts] = useState<MessageCounts>(EMPTY_COUNTS)
  const { value: boards } = useSmartBoardQuery(window.api.smartBoards.overview, 60_000)
  const enabledBoards = SMART_BOARD_IDS.filter((board) => boards?.[board].enabled)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [overIndex, setOverIndex] = useState<number | null>(null)
  const [overPosition, setOverPosition] = useState<'above' | 'below'>('above')
  const [composeOpen, setComposeOpen] = useState(false)
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle' })
  const [installing, setInstalling] = useState(false)
  const [fetching, setFetching] = useState(false)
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
      toast.error(errorMessage(err))
    } finally {
      setFetching(false)
    }
  }

  function clearCategoryDrag(): void {
    setDragIndex(null)
    setOverIndex(null)
  }

  function handleCategoryDrop(targetIndex: number): void {
    const source = dragIndex
    clearCategoryDrag()
    if (source === null) return
    const insertBase = overPosition === 'above' ? targetIndex : targetIndex + 1
    // After removing the source, subsequent indices shift left by 1.
    const insertAt = source < insertBase ? insertBase - 1 : insertBase
    if (source === insertAt) return
    const previous = categories
    const next = previous.slice()
    const [moved] = next.splice(source, 1)
    next.splice(insertAt, 0, moved)
    setCategories(next)
    window.api.settings
      .reorderCategories(next.map((c) => c.id))
      .then((s) => setCategories(s.categories))
      .catch((err) => {
        setCategories(previous)
        console.error('[categories] reorder failed:', err)
      })
  }

  useEffect(() => {
    window.api.accounts.list().then(setAccounts)
  }, [])

  // Re-read categories on every route change so edits made in Settings show
  // up as soon as the user navigates away from there. Cheap — it's a single
  // JSON file read in the main process.
  useEffect(() => {
    void pathname
    let cancelled = false
    window.api.settings.get().then((s) => {
      if (!cancelled) {
        setCategories(s.categories)
        setAllowUncategorized(s.allowUncategorized)
        setUncategorizedCountMode(s.uncategorizedCountMode)
      }
    })
    return () => {
      cancelled = true
    }
  }, [pathname])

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

  function handleInstallUpdate(): void {
    setInstalling(true)
    window.api.app.quitAndInstall().catch((err) => {
      console.error('[auto-updater] quitAndInstall failed:', err)
      setInstalling(false)
    })
  }

  return (
    <Sidebar collapsible="none" className="drag w-full">
      <SidebarHeader className="h-10 p-0" />
      <SidebarContent>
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
                  const { path, title } = SMART_BOARDS[board]
                  const Icon = SMART_BOARD_ICONS[board]
                  const { total, newCount } = boards[board]
                  const count = newCount || total
                  return (
                    <SidebarMenuItem key={board}>
                      <SidebarMenuButton asChild className="no-drag" isActive={pathname === path}>
                        <Link to={path}>
                          <Icon />
                          <span>{t(title)}</span>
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

        {categories.length > 0 && (
          <SidebarGroup>
            <SidebarGroupLabel>{t('nav.categories')}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {categories.map((category, index) => {
                  const path = `/category/${category.id}`
                  const isDragging = dragIndex === index
                  const isDropTarget = overIndex === index && dragIndex !== null
                  return (
                    <SidebarMenuItem
                      key={category.id}
                      draggable
                      onDragStart={(e) => {
                        setDragIndex(index)
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData('text/plain', category.id)
                      }}
                      onDragOver={(e) => {
                        if (dragIndex === null) return
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'move'
                        const rect = e.currentTarget.getBoundingClientRect()
                        const position = e.clientY - rect.top < rect.height / 2 ? 'above' : 'below'
                        if (overIndex !== index) setOverIndex(index)
                        if (overPosition !== position) setOverPosition(position)
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        handleCategoryDrop(index)
                      }}
                      onDragEnd={clearCategoryDrag}
                      className={cn(
                        'no-drag cursor-grab active:cursor-grabbing',
                        isDragging && 'opacity-40'
                      )}
                    >
                      {isDropTarget && overPosition === 'above' && (
                        <div className="pointer-events-none absolute inset-x-1 -top-px z-10 h-0.5 rounded-full bg-primary" />
                      )}
                      {isDropTarget && overPosition === 'below' && (
                        <div className="pointer-events-none absolute inset-x-1 -bottom-px z-10 h-0.5 rounded-full bg-primary" />
                      )}
                      <SidebarMenuButton
                        asChild
                        className="no-drag"
                        isActive={location.pathname === path}
                      >
                        <Link to={path} draggable={false}>
                          {(() => {
                            const Icon = categoryIconComponent(category.icon)
                            return <Icon />
                          })()}
                          <span>{category.name}</span>
                        </Link>
                      </SidebarMenuButton>
                      <CountBadge
                        count={
                          (category.countMode === 'total'
                            ? counts.categoryTotal[category.id]
                            : counts.categoryUnread[category.id]) ?? 0
                        }
                      />
                    </SidebarMenuItem>
                  )
                })}
                {allowUncategorized && (
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      asChild
                      className="no-drag"
                      isActive={location.pathname === '/others'}
                    >
                      <Link to="/others">
                        <TagIcon />
                        <span>{t('nav.other')}</span>
                      </Link>
                    </SidebarMenuButton>
                    <CountBadge
                      count={
                        uncategorizedCountMode === 'total' ? counts.otherTotal : counts.otherUnread
                      }
                    />
                  </SidebarMenuItem>
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        <SidebarGroup>
          <SidebarGroupLabel>
            {accounts.length === 1 && accounts[0]
              ? accountDisplayName(accounts[0])
              : t('nav.mailboxes')}
          </SidebarGroupLabel>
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
                        <span>{t(accounts.length > 1 ? view.allLabelKey : view.labelKey)}</span>
                      </Link>
                    </SidebarMenuButton>
                    <CountBadge count={mailViewCount(view.id, null, counts)} />
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {accounts.length > 1 &&
          accounts.map((account) => (
            <SidebarGroup key={account.id}>
              <SidebarGroupLabel>{accountDisplayName(account)}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {MAIL_VIEWS.map((view) => {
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
          ))}
      </SidebarContent>
      <SidebarFooter>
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
