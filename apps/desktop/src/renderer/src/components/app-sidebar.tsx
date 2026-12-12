import {
  type Account,
  accountDisplayName,
  CATEGORY_COUNT_MODE_DEFAULT,
  type Category,
  type CategoryCountMode,
  type MessageCounts,
  type UpdateState
} from '@shared/settings'
import {
  ArchiveIcon,
  CheckIcon,
  DownloadIcon,
  FlameIcon,
  InboxIcon,
  Loader2Icon,
  MailsIcon,
  PenSquareIcon,
  RefreshCwIcon,
  ReplyIcon,
  SettingsIcon,
  TagIcon
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { toast } from 'sonner'
import { ComposeDialog } from '@/components/compose-dialog'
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
import { categoryIconComponent } from '@/lib/category-icon'
import { useI18n } from '@/lib/i18n'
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
  needsReplyTotal: 0
}

function CountBadge({ count }: { count: number }): React.JSX.Element | null {
  if (count <= 0) return null
  return <SidebarMenuBadge>{count}</SidebarMenuBadge>
}

export function AppSidebar(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const location = useLocation()
  const pathname = location.pathname
  const [accounts, setAccounts] = useState<Account[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [allowUncategorized, setAllowUncategorized] = useState(true)
  const [uncategorizedCountMode, setUncategorizedCountMode] = useState<CategoryCountMode>(
    CATEGORY_COUNT_MODE_DEFAULT
  )
  const [counts, setCounts] = useState<MessageCounts>(EMPTY_COUNTS)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [overIndex, setOverIndex] = useState<number | null>(null)
  const [overPosition, setOverPosition] = useState<'above' | 'below'>('above')
  const [composeOpen, setComposeOpen] = useState(false)
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle' })
  const [installing, setInstalling] = useState(false)
  const [fetching, setFetching] = useState(false)

  /**
   * Pull new mail from every account in one go. Results land through the
   * regular `messages:changed` path, so lists and badges refresh on their own.
   */
  async function handleFetchAll(): Promise<void> {
    if (fetching) return
    setFetching(true)
    try {
      const summary = await window.api.sync.fetchAll()
      if (summary.failed > 0 && summary.added === 0) {
        toast.error(t('nav.fetchFailed'))
      } else {
        toast(
          summary.added > 0 ? t('nav.fetchDone', { count: summary.added }) : t('nav.fetchNothing')
        )
      }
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

  const refreshCounts = useCallback(() => {
    window.api.messages.counts().then((c) => {
      setCounts(c)
    })
  }, [])

  // Refresh on mount, on navigation, and whenever the main process tells us
  // messages changed (sync finished, flag flipped, category reassigned).
  useEffect(() => {
    void pathname
    refreshCounts()
  }, [refreshCounts, pathname])

  useEffect(() => {
    return window.api.messages.onChanged(() => {
      refreshCounts()
    })
  }, [refreshCounts])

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
                  disabled={fetching}
                  className="no-drag w-full justify-start gap-2 text-muted-foreground"
                  aria-label={t('nav.fetchAll')}
                >
                  {fetching ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
                  <span>{fetching ? t('nav.fetchingAll') : t('nav.fetchAll')}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{t('nav.fetchAllHint')}</TooltipContent>
            </Tooltip>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup className="pb-0">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  className="no-drag"
                  isActive={location.pathname === '/important'}
                >
                  <Link to="/important">
                    <FlameIcon />
                    <span>{t('inbox.important')}</span>
                  </Link>
                </SidebarMenuButton>
                <CountBadge count={counts.importantUnread} />
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  className="no-drag"
                  isActive={location.pathname === '/needs-reply'}
                >
                  <Link to="/needs-reply">
                    <ReplyIcon />
                    <span>{t('inbox.needsReply')}</span>
                  </Link>
                </SidebarMenuButton>
                <CountBadge count={counts.needsReplyTotal} />
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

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
          <SidebarGroupLabel>{t('nav.mailboxes')}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild className="no-drag" isActive={location.pathname === '/'}>
                  <Link to="/">
                    <MailsIcon />
                    <span>{t('nav.allInboxes')}</span>
                  </Link>
                </SidebarMenuButton>
                <CountBadge count={counts.inboxUnreadTotal} />
              </SidebarMenuItem>
              {accounts.map((account) => {
                const path = `/inbox/${account.id}`
                return (
                  <SidebarMenuItem key={account.id}>
                    <SidebarMenuButton
                      asChild
                      className="no-drag"
                      isActive={location.pathname === path}
                    >
                      <Link to={path}>
                        <InboxIcon />
                        <span>{accountDisplayName(account)}</span>
                      </Link>
                    </SidebarMenuButton>
                    <CountBadge count={counts.inboxUnread[account.id] ?? 0} />
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>{t('nav.completed')}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  className="no-drag"
                  isActive={location.pathname === '/completed'}
                >
                  <Link to="/completed">
                    <CheckIcon />
                    <span>{t('nav.recentlyCompleted')}</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {accounts.map((account) => {
                const path = `/completed/${account.id}`
                return (
                  <SidebarMenuItem key={account.id}>
                    <SidebarMenuButton
                      asChild
                      className="no-drag"
                      isActive={location.pathname === path}
                    >
                      <Link to={path}>
                        <CheckIcon />
                        <span>{accountDisplayName(account)}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>{t('nav.archived')}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  className="no-drag"
                  isActive={location.pathname === '/archive'}
                >
                  <Link to="/archive">
                    <ArchiveIcon />
                    <span>{t('nav.allArchived')}</span>
                  </Link>
                </SidebarMenuButton>
                <CountBadge count={counts.archiveUnreadTotal} />
              </SidebarMenuItem>
              {accounts.map((account) => {
                const path = `/archive/${account.id}`
                return (
                  <SidebarMenuItem key={account.id}>
                    <SidebarMenuButton
                      asChild
                      className="no-drag"
                      isActive={location.pathname === path}
                    >
                      <Link to={path}>
                        <ArchiveIcon />
                        <span>{accountDisplayName(account)}</span>
                      </Link>
                    </SidebarMenuButton>
                    <CountBadge count={counts.archiveUnread[account.id] ?? 0} />
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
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
