import {
  type Account,
  type AiDigestResult,
  type AiThreadSummary,
  accountDisplayName,
  type Category,
  type CompletedBatch,
  type Message,
  type MessagesQuery,
  type MessageWithBody,
  type PendingArchiveBatch
} from '@shared/settings'
import {
  ArchiveRestoreIcon,
  BookOpenIcon,
  CheckIcon,
  CornerUpLeftIcon,
  CornerUpRightIcon,
  FilterIcon,
  FlameIcon,
  Loader2Icon,
  MailIcon,
  MailOpenIcon,
  MessagesSquareIcon,
  RefreshCwIcon,
  ReplyAllIcon,
  ReplyIcon,
  SparklesIcon,
  WandSparklesIcon,
  XIcon
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { ComposeDialog, type ComposeMode } from '@/components/compose-dialog'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { categoryIconComponent } from '@/lib/category-icon'
import { type TFunction, useI18n, useT } from '@/lib/i18n'
import { buildSanitizedEmailDocument } from '@/lib/sanitize-email'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'

const OTHER_CATEGORY_VALUE = '__other__'

// Keep in sync with the `duration-200` on the list <li> below — the IPC call
// is deferred by this amount so the collapse animation has time to play.
const COMPLETE_ANIMATION_MS = 200

function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element) return false
  return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable
}

type MessageAction = 'complete' | 'uncomplete' | 'unarchive'
type ReaderShortcut = MessageAction | 'primaryAction' | 'replyAll' | 'forward' | 'replyAllWithAi'

function formatDate(locale: string, ms: number): string {
  const d = new Date(ms)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) {
    return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  }
  const sameYear = d.getFullYear() === now.getFullYear()
  return d.toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' })
  })
}

function senderLabel(t: TFunction, message: Message): string {
  if (message.from?.name) return message.from.name
  if (message.from?.address) return message.from.address
  return t('inbox.unknownSender')
}

function primaryActionForMessage(
  message: Pick<Message, 'archivedAt' | 'completedAt'>
): MessageAction {
  if (message.completedAt !== null) return 'uncomplete'
  if (message.archivedAt !== null) return 'unarchive'
  return 'complete'
}

type Props = {
  accountScoped?: boolean
  /**
   * When set, the page reads `:id` from the URL, filters by that category id,
   * and shows the category name as the header. Without it, every non-archived
   * message is listed (the default Inbox behavior — messages stay in the inbox
   * until archived, regardless of AI categorization).
   */
  categoryScoped?: boolean
  /**
   * The "Others" bucket — messages the AI has categorized but that didn't
   * match any of the user's categories (`categoryId === null` but
   * `categorizedAt !== null`).
   */
  otherScoped?: boolean
  /**
   * The "Archived" bucket — messages whose category has an `archive` action.
   * Combines with `accountScoped` for a per-account archive view.
   */
  archiveScoped?: boolean
  /**
   * The "Completed" bucket — locally completed messages with cached content
   * still inside the recent-retention window.
   */
  completedScoped?: boolean
  /** The "Important" bucket — messages the AI flagged as high priority. */
  importantScoped?: boolean
  /** The "Needs reply" bucket — messages the AI flagged as awaiting an answer. */
  needsReplyScoped?: boolean
}

export function InboxPage({
  accountScoped = false,
  categoryScoped = false,
  otherScoped = false,
  archiveScoped = false,
  completedScoped = false,
  importantScoped = false,
  needsReplyScoped = false
}: Props): React.JSX.Element {
  const { t, language, errorMessage } = useI18n()
  const locale = language
  const params = useParams<{ accountId?: string; id?: string }>()
  const accountId = accountScoped ? params.accountId : undefined
  const categoryId = categoryScoped ? params.id : undefined
  const [messages, setMessages] = useState<Message[] | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [allowUncategorized, setAllowUncategorized] = useState(true)
  const [selected, setSelected] = useState<{ accountId: string; uid: number } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [unreadOnly, setUnreadOnly] = useState(false)
  // Messages currently animating out of the list. We hold on to them with
  // a CSS height+opacity transition before firing the IPC call, so the row
  // visually collapses instead of popping out when the refetch drops it.
  const [exitingKeys, setExitingKeys] = useState<Set<string>>(() => new Set())
  const isMountedRef = useRef(true)
  const listRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef(new Map<string, HTMLButtonElement>())
  const shouldFocusSelectedRef = useRef(false)
  const lastRevealedSelectedKeyRef = useRef<string | null>(null)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    window.api.accounts.list().then((list) => {
      if (isMountedRef.current) setAccounts(list)
    })
  }, [])

  useEffect(() => {
    window.api.settings.get().then((s) => {
      if (isMountedRef.current) {
        setCategories(s.categories)
        setAllowUncategorized(s.allowUncategorized)
      }
    })
  }, [])

  const buildQuery = useCallback((): MessagesQuery => {
    const query: MessagesQuery = { accountId, limit: 1000 }
    if (categoryId) {
      query.categoryId = categoryId
    } else if (otherScoped) {
      query.other = true
    } else if (archiveScoped) {
      query.archived = true
    } else if (completedScoped) {
      query.completed = true
    } else if (importantScoped) {
      query.important = true
    } else if (needsReplyScoped) {
      query.needsReply = true
    } else {
      query.inbox = true
    }
    return query
  }, [
    accountId,
    categoryId,
    otherScoped,
    archiveScoped,
    completedScoped,
    importantScoped,
    needsReplyScoped
  ])

  const loadMessages = useCallback(async () => {
    const list = await window.api.messages.list(buildQuery())
    if (!isMountedRef.current) return
    setMessages(list)
  }, [buildQuery])

  // Refetch when the route changes.
  useEffect(() => {
    setMessages(null)
    setSelected(null)
    loadMessages()
  }, [loadMessages])

  // Live updates from the main process.
  useEffect(() => {
    return window.api.messages.onChanged(() => {
      loadMessages()
    })
  }, [loadMessages])

  const accountById = useMemo(() => {
    const map = new Map<string, Account>()
    for (const a of accounts) map.set(a.id, a)
    return map
  }, [accounts])

  const categoryById = useMemo(() => {
    const map = new Map<string, Category>()
    for (const c of categories) map.set(c.id, c)
    return map
  }, [categories])

  const currentAccount = accountId ? accountById.get(accountId) : undefined
  const currentCategory = categoryId ? categories.find((c) => c.id === categoryId) : undefined
  const accountLabel = currentAccount ? accountDisplayName(currentAccount) : t('nav.inbox')
  const headerTitle = categoryId
    ? (currentCategory?.name ?? t('inbox.unknownCategory'))
    : otherScoped
      ? allowUncategorized
        ? t('nav.other')
        : t('nav.inbox')
      : archiveScoped
        ? accountId
          ? t('inbox.titleArchive', { account: accountLabel })
          : t('nav.allArchived')
        : completedScoped
          ? accountId
            ? t('inbox.titleCompleted', { account: accountLabel })
            : t('nav.completed')
          : importantScoped
            ? t('inbox.titleImportant')
            : needsReplyScoped
              ? t('inbox.titleNeedsReply')
              : accountId
                ? t('inbox.titleInbox', { account: accountLabel })
                : t('nav.allInboxes')
  // The renderer tracks the currently-undoable local/server action and its
  // toast so Cmd+Z and the Undo button have a concrete inverse to fire.
  const activeActionRef = useRef<{
    toastId: string | number
    selectionBefore: { accountId: string; uid: number } | null
    undo: () => void
  } | null>(null)

  const visibleMessages = useMemo(() => {
    if (!messages) return null
    if (!unreadOnly) return messages
    // Pin the currently-selected message so it doesn't vanish the moment the
    // reader marks it as seen — it should stay visible until the user picks a
    // different message (at which point the filter can legitimately drop it).
    return messages.filter(
      (m) =>
        !m.seen ||
        (selected !== null && m.accountId === selected.accountId && m.uid === selected.uid)
    )
  }, [messages, unreadOnly, selected])
  const selectedIndex = useMemo(() => {
    if (!visibleMessages || !selected) return -1
    return visibleMessages.findIndex(
      (m) => m.accountId === selected.accountId && m.uid === selected.uid
    )
  }, [visibleMessages, selected])

  async function handleRefresh(): Promise<void> {
    setRefreshing(true)
    try {
      await window.api.sync.trigger(accountId)
      await loadMessages()
    } finally {
      if (isMountedRef.current) setRefreshing(false)
    }
  }

  const [analyzing, setAnalyzing] = useState(false)
  /**
   * Re-run the AI for the whole bucket currently on screen. Clears the cached
   * verdict of every visible message and lets the background pass work through
   * them — the same code path as a fresh sync, just user-triggered.
   */
  async function handleAnalyzeAll(): Promise<void> {
    if (!messages || messages.length === 0 || analyzing) return
    setAnalyzing(true)
    try {
      const result = await window.api.ai.reanalyze({ query: buildQuery() })
      toast(t('inbox.analyzeQueued', { count: result.queued }))
      await loadMessages()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      if (isMountedRef.current) setAnalyzing(false)
    }
  }

  // --- Catch-up digest ------------------------------------------------------
  // On-demand summary of the bucket on screen. Lives above the message list
  // so it reads as "here's the gist of this view", and collapses to a button
  // when there's nothing to show (empty bucket / feature off / error).
  const [digest, setDigest] = useState<AiDigestResult | null>(null)
  const [digesting, setDigesting] = useState(false)
  const [digestOpen, setDigestOpen] = useState(true)
  const [digestFeatureOn, setDigestFeatureOn] = useState(false)

  useEffect(() => {
    window.api.settings.get().then((s) => {
      if (isMountedRef.current) setDigestFeatureOn(s.aiFeatures.digest)
    })
  }, [])

  async function handleDigest(): Promise<void> {
    if (digesting) return
    setDigesting(true)
    try {
      const result = await window.api.ai.digest({ query: buildQuery() })
      if (!isMountedRef.current) return
      setDigest(result.points.length > 0 ? result : null)
      setDigestOpen(true)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      if (isMountedRef.current) setDigesting(false)
    }
  }

  const selectMessageAtIndex = useCallback(
    (index: number, options?: { focus?: boolean }) => {
      if (!visibleMessages || visibleMessages.length === 0) return
      const nextMessage = visibleMessages[index]
      if (!nextMessage) return
      shouldFocusSelectedRef.current = options?.focus ?? false
      setSelected({ accountId: nextMessage.accountId, uid: nextMessage.uid })
    },
    [visibleMessages]
  )

  const undoActiveBatch = useCallback((): void => {
    const active = activeActionRef.current
    if (!active) return
    activeActionRef.current = null
    toast.dismiss(active.toastId)
    if (active.selectionBefore) setSelected(active.selectionBefore)
    // Clear exit animations so the restored rows slide back in at full height
    // instead of being left in the collapsed state.
    setExitingKeys(new Set())
    active.undo()
  }, [])

  const enqueueMessageAction = useCallback(
    async (
      mode: MessageAction,
      entries: { accountId: string; uid: number; subject: string | null }[],
      selectionBefore: { accountId: string; uid: number } | null
    ): Promise<void> => {
      if (entries.length === 0) return

      const previousToast = activeActionRef.current?.toastId
      activeActionRef.current = null
      if (previousToast !== undefined) toast.dismiss(previousToast)

      try {
        const entriesArg = entries.map((e) => ({ accountId: e.accountId, uid: e.uid }))
        const batch: PendingArchiveBatch | CompletedBatch =
          mode === 'unarchive'
            ? await window.api.messages.unarchive(entriesArg)
            : mode === 'complete'
              ? await window.api.messages.complete(entriesArg)
              : await window.api.messages.uncomplete(entriesArg)

        const label = mode === 'complete' ? t('inbox.toastCompleted') : t('inbox.toastMovedToInbox')
        const description =
          entries.length === 1
            ? entries[0].subject || t('inbox.noSubject')
            : t('inbox.toastMessageCount', { count: entries.length })
        const duration =
          'scheduledAt' in batch ? Math.max(1000, batch.scheduledAt - Date.now()) : 5000
        const undo = (): void => {
          if (mode === 'unarchive') {
            window.api.messages.cancelPendingBatch(batch.id).catch((err) => {
              console.error('cancelPendingBatch failed:', err)
            })
            return
          }
          const inverse =
            mode === 'complete'
              ? window.api.messages.uncomplete(entriesArg)
              : window.api.messages.complete(entriesArg)
          inverse.catch((err) => console.error(`${mode} undo failed:`, err))
        }
        const toastId = toast(label, {
          description,
          duration,
          action: {
            label: t('common.undo'),
            onClick: () => undoActiveBatch()
          },
          onAutoClose: () => {
            if (activeActionRef.current?.toastId === toastId) {
              activeActionRef.current = null
            }
          }
        })

        activeActionRef.current = { toastId, selectionBefore, undo }
      } catch (err) {
        console.error(`${mode} enqueue failed:`, err)
        toast.error(
          mode === 'complete' ? t('inbox.toastCompleteFailed') : t('inbox.toastMoveFailed')
        )
      }
    },
    [undoActiveBatch, t]
  )

  const handleMessageAction = useCallback(
    (
      action: MessageAction,
      message: Pick<Message, 'accountId' | 'uid' | 'subject' | 'archivedAt' | 'completedAt'>
    ) => {
      if (action === 'complete' && (message.archivedAt !== null || message.completedAt !== null))
        return
      if (action === 'uncomplete' && message.completedAt === null) return
      if (action === 'unarchive' && message.archivedAt === null) return

      // Move selection to a neighbor before the list refetch drops this
      // message, so the reader pane lands on something instead of going blank.
      const selectionBefore = selected
      if (visibleMessages) {
        const idx = visibleMessages.findIndex(
          (m) => m.accountId === message.accountId && m.uid === message.uid
        )
        if (idx >= 0) {
          const neighbor = visibleMessages[idx + 1] ?? visibleMessages[idx - 1] ?? null
          setSelected(neighbor ? { accountId: neighbor.accountId, uid: neighbor.uid } : null)
        }
      }

      // Mark the row as exiting so the <li>'s grid-rows + opacity transition
      // plays, then fire the IPC after the animation has had time to finish.
      const key = `${message.accountId}:${message.uid}`
      setExitingKeys((prev) => {
        const next = new Set(prev)
        next.add(key)
        return next
      })
      window.setTimeout(() => {
        if (!isMountedRef.current) return
        void enqueueMessageAction(
          action,
          [{ accountId: message.accountId, uid: message.uid, subject: message.subject ?? null }],
          selectionBefore
        )
      }, COMPLETE_ANIMATION_MS)
    },
    [visibleMessages, selected, enqueueMessageAction]
  )

  const handleCompleteAll = useCallback(() => {
    if (!visibleMessages || visibleMessages.length === 0) return
    const targets = visibleMessages.filter((m) => m.archivedAt === null && m.completedAt === null)
    if (targets.length === 0) return
    const selectionBefore = selected
    setSelected(null)
    setExitingKeys((prev) => {
      const next = new Set(prev)
      for (const t of targets) next.add(`${t.accountId}:${t.uid}`)
      return next
    })
    window.setTimeout(() => {
      if (!isMountedRef.current) return
      void enqueueMessageAction(
        'complete',
        targets.map((m) => ({ accountId: m.accountId, uid: m.uid, subject: m.subject })),
        selectionBefore
      )
    }, COMPLETE_ANIMATION_MS)
  }, [visibleMessages, selected, enqueueMessageAction])

  // Drop exiting keys for rows that are no longer in the list (action
  // committed, refetch dropped them) so the set doesn't grow unbounded.
  useEffect(() => {
    if (!messages) return
    setExitingKeys((prev) => {
      if (prev.size === 0) return prev
      const alive = new Set(messages.map((m) => `${m.accountId}:${m.uid}`))
      let changed = false
      const next = new Set<string>()
      for (const key of prev) {
        if (alive.has(key)) next.add(key)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [messages])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key.toLowerCase() !== 'z') return
      if (!(event.metaKey || event.ctrlKey)) return
      if (event.shiftKey || event.altKey) return
      if (isEditableTarget(event.target)) return
      if (!activeActionRef.current) return
      event.preventDefault()
      undoActiveBatch()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [undoActiveBatch])

  const handleListKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (!visibleMessages || visibleMessages.length === 0) return

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        const nextIndex =
          selectedIndex < 0 ? 0 : Math.min(selectedIndex + 1, visibleMessages.length - 1)
        selectMessageAtIndex(nextIndex, { focus: true })
        return
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault()
        const nextIndex =
          selectedIndex < 0 ? visibleMessages.length - 1 : Math.max(selectedIndex - 1, 0)
        selectMessageAtIndex(nextIndex, { focus: true })
        return
      }

      if (event.key === 'Home') {
        event.preventDefault()
        selectMessageAtIndex(0, { focus: true })
        return
      }

      if (event.key === 'End') {
        event.preventDefault()
        selectMessageAtIndex(visibleMessages.length - 1, { focus: true })
        return
      }
    },
    [visibleMessages, selectMessageAtIndex, selectedIndex]
  )

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented) return
      if (event.key.toLowerCase() !== 'e') return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isEditableTarget(event.target)) return
      if (!visibleMessages || selectedIndex < 0) return
      const current = visibleMessages[selectedIndex]
      if (!current) return
      event.preventDefault()
      handleMessageAction(primaryActionForMessage(current), current)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visibleMessages, selectedIndex, handleMessageAction])

  useEffect(() => {
    if (selected === null) {
      lastRevealedSelectedKeyRef.current = null
    }
  }, [selected])

  useEffect(() => {
    if (!visibleMessages || visibleMessages.length === 0 || selectedIndex < 0) return
    const selectedMessage = visibleMessages[selectedIndex]
    const selectedKey = `${selectedMessage.accountId}:${selectedMessage.uidValidity}:${selectedMessage.uid}`
    const selectionChanged = lastRevealedSelectedKeyRef.current !== selectedKey
    if (!selectionChanged && !shouldFocusSelectedRef.current) return

    const selectedItem = itemRefs.current.get(selectedKey)
    if (!selectedItem) return

    lastRevealedSelectedKeyRef.current = selectedKey
    if (shouldFocusSelectedRef.current) {
      selectedItem.focus()
      shouldFocusSelectedRef.current = false
    }
    selectedItem.scrollIntoView({ block: 'nearest' })
  }, [visibleMessages, selectedIndex])

  return (
    <ResizablePanelGroup orientation="horizontal" className="h-full">
      <ResizablePanel id="messages" defaultSize="35%" minSize="20%" maxSize="55%">
        <div className="bg-surface flex h-full flex-col border-r">
          <div className="drag flex h-11 shrink-0 items-center justify-between gap-2 border-b px-4">
            <h2 className="truncate text-sm font-semibold">{headerTitle}</h2>
            <div className="flex items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => setUnreadOnly((v) => !v)}
                    className={cn(
                      'no-drag rounded p-1 text-muted-foreground hover:bg-muted',
                      unreadOnly && 'bg-muted text-foreground'
                    )}
                    aria-label={t('inbox.showUnreadOnly')}
                    aria-pressed={unreadOnly}
                  >
                    <FilterIcon className="size-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {unreadOnly ? t('inbox.showingUnreadOnly') : t('inbox.showUnreadOnly')}
                </TooltipContent>
              </Tooltip>
              {(categoryScoped || otherScoped) && visibleMessages && visibleMessages.length > 0 && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={handleCompleteAll}
                      className="no-drag rounded p-1 text-muted-foreground hover:bg-muted"
                      aria-label={t('inbox.completeAll')}
                    >
                      <CheckIcon className="size-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{t('inbox.completeAll')}</TooltipContent>
                </Tooltip>
              )}
              {digestFeatureOn && visibleMessages && visibleMessages.length > 0 && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={handleDigest}
                      disabled={digesting}
                      className="no-drag rounded p-1 text-muted-foreground hover:bg-muted disabled:opacity-50"
                      aria-label={t('inbox.digest')}
                    >
                      {digesting ? (
                        <Loader2Icon className="size-4 animate-spin" />
                      ) : (
                        <BookOpenIcon className="size-4" />
                      )}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {digesting ? t('inbox.digesting') : t('inbox.digest')}
                  </TooltipContent>
                </Tooltip>
              )}
              {visibleMessages && visibleMessages.length > 0 && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={handleAnalyzeAll}
                      disabled={analyzing || refreshing}
                      className="no-drag rounded p-1 text-muted-foreground hover:bg-muted disabled:opacity-50"
                      aria-label={t('inbox.analyzeAll')}
                    >
                      {analyzing ? (
                        <Loader2Icon className="size-4 animate-spin" />
                      ) : (
                        <WandSparklesIcon className="size-4" />
                      )}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {analyzing ? t('inbox.analyzingNow') : t('inbox.analyzeAll')}
                  </TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={handleRefresh}
                    disabled={refreshing}
                    className="no-drag rounded p-1 text-muted-foreground hover:bg-muted disabled:opacity-50"
                    aria-label={t('inbox.refresh')}
                  >
                    {refreshing ? (
                      <Loader2Icon className="size-4 animate-spin" />
                    ) : (
                      <RefreshCwIcon className="size-4" />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t('inbox.syncNow')}</TooltipContent>
              </Tooltip>
            </div>
          </div>
          <div
            ref={listRef}
            className="flex-1 overflow-auto focus:outline-none"
            tabIndex={0}
            role="listbox"
            aria-label={t('inbox.messagesAria')}
            aria-activedescendant={
              selectedIndex >= 0 && visibleMessages
                ? `message-${visibleMessages[selectedIndex].accountId}-${visibleMessages[selectedIndex].uidValidity}-${visibleMessages[selectedIndex].uid}`
                : undefined
            }
            onKeyDown={handleListKeyDown}
          >
            {digest && digest.points.length > 0 && (
              <div className="border-b bg-muted/40 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <BookOpenIcon className="size-3.5" />
                    {t('inbox.digestTitle', { count: digest.covered })}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setDigestOpen((v) => !v)}
                      className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted"
                    >
                      {digestOpen ? t('inbox.collapse') : t('inbox.expand')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDigest(null)}
                      aria-label={t('inbox.dismissDigest')}
                      className="rounded p-1 text-muted-foreground hover:bg-muted"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </div>
                </div>
                {digestOpen && (
                  <ul className="mt-2 space-y-1 text-sm text-foreground">
                    {digest.points.map((point) => (
                      <li key={point} className="flex gap-2">
                        <span aria-hidden="true" className="text-muted-foreground">
                          •
                        </span>
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {visibleMessages === null ? (
              <div className="px-4 py-6 text-sm text-muted-foreground">{t('common.loading')}</div>
            ) : visibleMessages.length === 0 ? (
              <div className="px-4 py-6 text-sm text-muted-foreground">
                {unreadOnly
                  ? t('inbox.emptyUnread')
                  : categoryId
                    ? t('inbox.emptyCategory')
                    : otherScoped
                      ? t('inbox.emptyOther')
                      : archiveScoped
                        ? t('inbox.emptyArchive')
                        : completedScoped
                          ? t('inbox.emptyCompleted')
                          : importantScoped
                            ? t('inbox.emptyImportant')
                            : needsReplyScoped
                              ? t('inbox.emptyNeedsReply')
                              : t('inbox.emptyInbox')}
              </div>
            ) : (
              <ul>
                {visibleMessages.map((m) => {
                  const isSelected = selected?.accountId === m.accountId && selected.uid === m.uid
                  const account = accountById.get(m.accountId)
                  const unread = !m.seen
                  const itemKey = `${m.accountId}:${m.uidValidity}:${m.uid}`
                  const exitKey = `${m.accountId}:${m.uid}`
                  const isExiting = exitingKeys.has(exitKey)
                  return (
                    <li
                      key={itemKey}
                      className={cn(
                        'grid transition-[grid-template-rows,opacity] duration-200 ease-in-out',
                        isExiting ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'
                      )}
                      aria-hidden={isExiting || undefined}
                    >
                      <div className="min-h-0 overflow-hidden border-b">
                        <button
                          id={`message-${m.accountId}-${m.uidValidity}-${m.uid}`}
                          ref={(node) => {
                            if (node) {
                              itemRefs.current.set(itemKey, node)
                              return
                            }
                            itemRefs.current.delete(itemKey)
                          }}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          tabIndex={isExiting ? -1 : isSelected || selected === null ? 0 : -1}
                          onClick={() => {
                            if (isExiting) return
                            setSelected({ accountId: m.accountId, uid: m.uid })
                            listRef.current?.focus()
                          }}
                          onKeyDown={(event) => {
                            handleListKeyDown(event)
                          }}
                          className={cn(
                            'relative flex w-full flex-col items-start gap-1 py-3 pr-4 pl-6 text-left transition-colors hover:bg-muted/60 focus:outline-none',
                            isSelected && 'bg-muted'
                          )}
                        >
                          {unread && (
                            <>
                              <span
                                aria-hidden="true"
                                className="absolute top-[18px] left-2 size-2 rounded-full bg-sky-500"
                              />
                              <span className="sr-only">{t('inbox.unread')}</span>
                            </>
                          )}
                          <div className="flex w-full items-baseline justify-between gap-2">
                            <span
                              className={cn(
                                'flex min-w-0 items-center gap-1.5 truncate text-sm',
                                unread ? 'font-semibold' : 'font-medium'
                              )}
                            >
                              {(m.aiPriority === 'high' || m.aiNeedsReply) && (
                                <span className="flex shrink-0 items-center gap-1">
                                  {m.aiPriority === 'high' && (
                                    <FlameIcon
                                      aria-label={t('inbox.urgentFlag')}
                                      className="size-3.5 text-rose-500"
                                    />
                                  )}
                                  {m.aiNeedsReply && (
                                    <ReplyIcon
                                      aria-label={t('inbox.needsReply')}
                                      className="size-3.5 text-amber-600"
                                    />
                                  )}
                                </span>
                              )}
                              <span className="truncate">{senderLabel(t, m)}</span>
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">
                              {formatDate(locale, m.date)}
                            </span>
                          </div>
                          <div
                            className={cn('line-clamp-1 w-full text-sm', unread && 'font-medium')}
                          >
                            {m.subject || t('inbox.noSubject')}
                          </div>
                          {(m.aiSummary || m.snippet) && (
                            <div
                              className={cn(
                                'w-full whitespace-pre-line text-xs text-muted-foreground',
                                !m.aiSummary && 'line-clamp-2'
                              )}
                            >
                              {m.aiSummary || m.snippet}
                            </div>
                          )}
                          <MessageMeta
                            message={m}
                            category={
                              m.categoryId ? (categoryById.get(m.categoryId) ?? null) : null
                            }
                            allowUncategorized={allowUncategorized}
                            account={!accountId ? (account ?? null) : null}
                          />
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="reader" defaultSize="65%" minSize="35%">
        <div className="bg-surface h-full">
          <MessageReader selected={selected} onMessageAction={handleMessageAction} />
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}

function MessageMeta({
  message,
  category,
  allowUncategorized,
  account
}: {
  message: Message
  category: Category | null
  allowUncategorized: boolean
  account: Account | null
}): React.JSX.Element | null {
  const t = useT()
  const isAnalyzing = message.categorizedAt === null
  const CategoryIcon = category ? categoryIconComponent(category.icon) : null
  const categoryLabel = isAnalyzing
    ? null
    : category
      ? category.name
      : allowUncategorized && message.categoryId === null
        ? t('nav.other')
        : null
  const accountLabel = account ? accountDisplayName(account) : null

  if (!isAnalyzing && !categoryLabel && !accountLabel) return null

  return (
    <div className="flex w-full items-center gap-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
      {isAnalyzing ? (
        <span className="flex items-center gap-1">
          <Loader2Icon className="size-3 animate-spin" />
          <span>{t('inbox.analyzing')}</span>
        </span>
      ) : (
        categoryLabel && (
          <span className="flex items-center gap-1">
            {CategoryIcon && <CategoryIcon className="size-3" />}
            <span>{categoryLabel}</span>
          </span>
        )
      )}
      {(isAnalyzing || categoryLabel) && accountLabel && <span aria-hidden="true">·</span>}
      {accountLabel && <span>{accountLabel}</span>}
    </div>
  )
}

function ToolbarButton({
  label,
  hotkey,
  onClick,
  disabled,
  pressed,
  children
}: {
  label: string
  hotkey?: string
  onClick: () => void
  disabled?: boolean
  /** Renders a toggled state (used by the AI flag buttons). */
  pressed?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
          aria-pressed={pressed}
          className={cn(
            'no-drag flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60',
            pressed && 'bg-muted text-foreground'
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        <span>{label}</span>
        {hotkey && <span className="ml-2 text-muted opacity-80">{hotkey}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

function MessageToolbar({
  t,
  message,
  onToggleSeen,
  categories,
  allowUncategorized,
  onSetCategory,
  onPrimaryAction,
  onReply,
  onReplyAll,
  onForward,
  onReplyAllWithAi,
  onReanalyze,
  reanalyzing,
  onToggleNeedsReply,
  onToggleImportant,
  onSummarizeThread,
  summarizingThread,
  threadFeatureOn
}: {
  t: TFunction
  message: MessageWithBody
  onToggleSeen: () => void
  categories: Category[]
  allowUncategorized: boolean
  onSetCategory: (categoryId: string | null) => void
  onPrimaryAction: () => void
  onReply: () => void
  onReplyAll: () => void
  onForward: () => void
  onReplyAllWithAi: () => void
  onReanalyze: () => void
  reanalyzing: boolean
  onToggleNeedsReply: () => void
  onToggleImportant: () => void
  onSummarizeThread: () => void
  summarizingThread: boolean
  threadFeatureOn: boolean
}): React.JSX.Element {
  const isCategorized = message.categorizedAt !== null
  // Radix Select treats '' as the placeholder state — use it when the message
  // has never been categorized so the trigger falls back to the placeholder
  // text instead of highlighting an item that isn't really selected.
  const selectValue = !isCategorized
    ? ''
    : message.categoryId
      ? message.categoryId
      : allowUncategorized
        ? OTHER_CATEGORY_VALUE
        : ''
  const isArchived = message.archivedAt !== null
  const isCompleted = message.completedAt !== null
  const returnToInbox = isArchived || isCompleted

  return (
    <div className="drag flex h-11 shrink-0 items-center gap-1 border-b px-3">
      <ToolbarButton
        label={message.seen ? t('inbox.markAsUnread') : t('inbox.markAsRead')}
        onClick={onToggleSeen}
      >
        {message.seen ? <MailIcon className="size-4" /> : <MailOpenIcon className="size-4" />}
      </ToolbarButton>
      <ToolbarButton
        label={returnToInbox ? t('inbox.moveBackToInbox') : t('inbox.complete')}
        hotkey="E"
        onClick={onPrimaryAction}
      >
        {returnToInbox ? (
          <ArchiveRestoreIcon className="size-4" />
        ) : (
          <CheckIcon className="size-4" />
        )}
      </ToolbarButton>
      <span className="mx-1 h-5 w-px bg-border" />
      <ToolbarButton label={t('inbox.reply')} onClick={onReply}>
        <CornerUpLeftIcon className="size-4" />
      </ToolbarButton>
      <ToolbarButton label={t('inbox.replyAll')} hotkey="R" onClick={onReplyAll}>
        <ReplyAllIcon className="size-4" />
      </ToolbarButton>
      <ToolbarButton label={t('inbox.forward')} hotkey="F" onClick={onForward}>
        <CornerUpRightIcon className="size-4" />
      </ToolbarButton>
      <ToolbarButton label={t('inbox.replyAllWithAi')} hotkey="I" onClick={onReplyAllWithAi}>
        <SparklesIcon className="size-4" />
      </ToolbarButton>
      <span className="mx-1 h-5 w-px bg-border" />
      <ToolbarButton
        label={
          message.aiPriority === 'high' ? t('inbox.unmarkImportant') : t('inbox.markImportant')
        }
        onClick={onToggleImportant}
        pressed={message.aiPriority === 'high'}
      >
        <FlameIcon className="size-4" />
      </ToolbarButton>
      <ToolbarButton
        label={message.aiNeedsReply ? t('inbox.unmarkNeedsReply') : t('inbox.markNeedsReply')}
        onClick={onToggleNeedsReply}
        pressed={message.aiNeedsReply === true}
      >
        <ReplyIcon className="size-4" />
      </ToolbarButton>
      <ToolbarButton
        label={reanalyzing ? t('inbox.analyzingNow') : t('inbox.analyzeAgain')}
        onClick={onReanalyze}
        disabled={reanalyzing}
      >
        {reanalyzing ? (
          <Loader2Icon className="size-4 animate-spin" />
        ) : (
          <WandSparklesIcon className="size-4" />
        )}
      </ToolbarButton>
      {threadFeatureOn && (
        <ToolbarButton
          label={summarizingThread ? t('inbox.summarizingThread') : t('inbox.summarizeThread')}
          onClick={onSummarizeThread}
          disabled={summarizingThread}
        >
          {summarizingThread ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : (
            <MessagesSquareIcon className="size-4" />
          )}
        </ToolbarButton>
      )}
      <Select
        value={selectValue}
        onValueChange={(value) => {
          onSetCategory(value === OTHER_CATEGORY_VALUE ? null : value)
        }}
      >
        <SelectTrigger
          size="sm"
          className="no-drag ml-1 h-7 border-0 bg-transparent px-2 text-xs shadow-none hover:bg-muted data-[state=open]:bg-muted"
          aria-label={t('inbox.categoryAria')}
        >
          <SelectValue placeholder={t('inbox.uncategorized')} />
        </SelectTrigger>
        <SelectContent>
          {allowUncategorized && (
            <SelectItem value={OTHER_CATEGORY_VALUE}>{t('nav.other')}</SelectItem>
          )}
          {categories.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function MessageReader({
  selected,
  onMessageAction
}: {
  selected: { accountId: string; uid: number } | null
  onMessageAction: (
    action: MessageAction,
    message: Pick<MessageWithBody, 'accountId' | 'uid' | 'subject' | 'archivedAt' | 'completedAt'>
  ) => void
}): React.JSX.Element {
  const { t, language, errorMessage } = useI18n()
  const [message, setMessage] = useState<MessageWithBody | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadRemoteImages, setLoadRemoteImages] = useState(false)
  const [categories, setCategories] = useState<Category[]>([])
  const [allowUncategorized, setAllowUncategorized] = useState(true)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [compose, setCompose] = useState<{
    mode: ComposeMode
    aiPromptOpen?: boolean
  } | null>(null)
  const [reanalyzing, setReanalyzing] = useState(false)
  const [threadSummary, setThreadSummaryState] = useState<AiThreadSummary | null>(null)
  const [summarizingThread, setSummarizingThread] = useState(false)
  const [threadFeatureOn, setThreadFeatureOn] = useState(false)

  useEffect(() => {
    window.api.settings.get().then((s) => setThreadFeatureOn(s.aiFeatures.threadSummary))
  }, [])

  // Drop the summary card when the user opens a different message. (The
  // effect body doesn't read `selected`; it exists so this runs on selection
  // changes.)
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on selection change
  useEffect(() => {
    setThreadSummaryState(null)
  }, [selected])

  useEffect(() => {
    let cancelled = false
    window.api.accounts.list().then((list) => {
      if (!cancelled) setAccounts(list)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Read the user's preference whenever a different message is opened —
  // gives newly-toggled values a chance to take effect without a full reload.
  useEffect(() => {
    if (!selected) return
    let cancelled = false
    window.api.settings.get().then((s) => {
      if (cancelled) return
      setLoadRemoteImages(s.loadRemoteImages)
      setCategories(s.categories)
      setAllowUncategorized(s.allowUncategorized)
    })
    return () => {
      cancelled = true
    }
  }, [selected])

  useEffect(() => {
    if (!selected) {
      setMessage(null)
      return
    }
    let cancelled = false
    setLoading(true)
    window.api.messages
      .get(selected.accountId, selected.uid)
      .then((m) => {
        if (cancelled) return
        setMessage(m)
        setLoading(false)
        if (m && !m.seen) {
          setMessage({ ...m, seen: true })
          window.api.messages
            .setSeen(m.accountId, m.uid, true)
            .catch((err) => console.error('setSeen failed:', err))
        }
      })
      .catch(() => {
        if (cancelled) return
        setMessage(null)
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selected])

  const handlePrimaryAction = useCallback((): void => {
    if (!message) return
    onMessageAction(primaryActionForMessage(message), message)
  }, [message, onMessageAction])

  const runReaderShortcut = useCallback(
    (shortcut: ReaderShortcut) => {
      if (shortcut === 'replyAll') {
        setCompose({ mode: 'replyAll' })
        return
      }
      if (shortcut === 'forward') {
        setCompose({ mode: 'forward' })
        return
      }
      if (shortcut === 'replyAllWithAi') {
        setCompose({ mode: 'replyAll', aiPromptOpen: true })
        return
      }
      if (!message) return
      if (shortcut === 'primaryAction') {
        onMessageAction(primaryActionForMessage(message), message)
        return
      }
      onMessageAction(shortcut, message)
    },
    [message, onMessageAction]
  )

  // R → Reply All, F → Forward, while a message is open and focus isn't in
  // an editable field (the message list listbox counts as non-editable).
  useEffect(() => {
    if (!message || compose) return
    function onKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (isEditableTarget(event.target)) return
      const key = event.key.toLowerCase()
      if (key === 'r') {
        event.preventDefault()
        runReaderShortcut('replyAll')
      } else if (key === 'f') {
        event.preventDefault()
        runReaderShortcut('forward')
      } else if (key === 'i') {
        event.preventDefault()
        runReaderShortcut('replyAllWithAi')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [message, compose, runReaderShortcut])

  if (!selected) {
    return (
      <div className="bg-surface flex h-full items-center justify-center text-sm text-muted-foreground">
        {t('inbox.selectMessage')}
      </div>
    )
  }

  if (loading || !message) {
    return (
      <div className="bg-surface flex h-full items-center justify-center text-sm text-muted-foreground">
        {t('common.loading')}
      </div>
    )
  }

  async function handleToggleSeen(): Promise<void> {
    if (!message) return
    const next = !message.seen
    setMessage({ ...message, seen: next })
    try {
      await window.api.messages.setSeen(message.accountId, message.uid, next)
    } catch (err) {
      console.error('setSeen failed:', err)
      setMessage((prev) => (prev ? { ...prev, seen: !next } : prev))
    }
  }

  async function handleSetCategory(categoryId: string | null): Promise<void> {
    if (!message) return
    if (message.categorizedAt !== null && message.categoryId === categoryId) return
    const previous = {
      categoryId: message.categoryId,
      categorizedAt: message.categorizedAt,
      aiPriority: message.aiPriority,
      aiNeedsReply: message.aiNeedsReply
    }
    // A manual tag clears the AI priority/needs-reply verdict in the main
    // process too, so drop them optimistically here.
    setMessage({
      ...message,
      categoryId,
      categorizedAt: Date.now(),
      aiPriority: null,
      aiNeedsReply: null
    })
    try {
      await window.api.messages.setCategory(message.accountId, message.uid, categoryId)
    } catch (err) {
      console.error('setCategory failed:', err)
      setMessage((prev) => (prev ? { ...prev, ...previous } : prev))
    }
  }

  /** Re-run the AI verdict for just this message. */
  async function handleReanalyze(): Promise<void> {
    if (!message || reanalyzing) return
    setReanalyzing(true)
    setMessage({ ...message, categorizedAt: null })
    try {
      await window.api.ai.reanalyze({ accountId: message.accountId, uid: message.uid })
      const fresh = await window.api.messages.get(message.accountId, message.uid)
      if (fresh) setMessage(fresh)
    } catch (err) {
      toast.error(errorMessage(err))
      setMessage((prev) => (prev ? { ...prev, categorizedAt: message.categorizedAt } : prev))
    } finally {
      setReanalyzing(false)
    }
  }

  async function handleToggleNeedsReply(): Promise<void> {
    if (!message) return
    const next = !(message.aiNeedsReply ?? false)
    setMessage({ ...message, aiNeedsReply: next, categorizedAt: Date.now() })
    try {
      await window.api.messages.setNeedsReply(message.accountId, message.uid, next)
    } catch (err) {
      console.error('setNeedsReply failed:', err)
      setMessage((prev) => (prev ? { ...prev, aiNeedsReply: message.aiNeedsReply } : prev))
    }
  }

  async function handleToggleImportant(): Promise<void> {
    if (!message) return
    const next = message.aiPriority === 'high' ? null : 'high'
    setMessage({ ...message, aiPriority: next })
    try {
      await window.api.messages.setPriority(message.accountId, message.uid, next)
    } catch (err) {
      console.error('setPriority failed:', err)
      setMessage((prev) => (prev ? { ...prev, aiPriority: message.aiPriority } : prev))
    }
  }

  // --- Conversation summary -------------------------------------------------
  // Cached per thread in the main process; the reader only asks on click so
  // token spend stays user-driven. State + effects live with the other reader
  // hooks (top of the component) — see `threadSummary` below the loading guard.
  async function handleSummarizeThread(): Promise<void> {
    if (!message || summarizingThread) return
    setSummarizingThread(true)
    try {
      const result = await window.api.ai.summarizeThread(message.accountId, message.uid)
      setThreadSummaryState(result)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSummarizingThread(false)
    }
  }

  return (
    <article className="flex h-full flex-col">
      <MessageToolbar
        t={t}
        message={message}
        onToggleSeen={handleToggleSeen}
        categories={categories}
        allowUncategorized={allowUncategorized}
        onSetCategory={handleSetCategory}
        onPrimaryAction={handlePrimaryAction}
        onReply={() => setCompose({ mode: 'reply' })}
        onReplyAll={() => setCompose({ mode: 'replyAll' })}
        onForward={() => setCompose({ mode: 'forward' })}
        onReplyAllWithAi={() => setCompose({ mode: 'replyAll', aiPromptOpen: true })}
        onReanalyze={handleReanalyze}
        reanalyzing={reanalyzing}
        onToggleNeedsReply={handleToggleNeedsReply}
        onToggleImportant={handleToggleImportant}
        onSummarizeThread={handleSummarizeThread}
        summarizingThread={summarizingThread}
        threadFeatureOn={threadFeatureOn}
      />
      <header className="shrink-0 border-b px-6 pt-6 pb-4">
        {(message.aiPriority === 'high' || message.aiNeedsReply) && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            {message.aiPriority === 'high' && (
              <span className="flex items-center gap-1 rounded-full bg-rose-500/10 px-2 py-0.5 text-xs font-medium text-rose-600">
                <FlameIcon className="size-3.5" />
                {t('inbox.important')}
              </span>
            )}
            {message.aiNeedsReply && (
              <span className="flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-700">
                <ReplyIcon className="size-3.5" />
                {t('inbox.needsReply')}
              </span>
            )}
          </div>
        )}
        {message.aiSummary && (
          <div className="mb-4 rounded-lg bg-muted px-4 py-3 text-sm whitespace-pre-line text-muted-foreground">
            {message.aiSummary}
          </div>
        )}
        {threadSummary && (
          <div className="mb-4 rounded-lg border bg-muted/40 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <MessagesSquareIcon className="size-3.5" />
                {t('inbox.threadSummaryTitle', { count: threadSummary.messageCount })}
              </span>
              <button
                type="button"
                onClick={() => setThreadSummaryState(null)}
                aria-label={t('inbox.dismissDigest')}
                className="rounded p-1 text-muted-foreground hover:bg-muted"
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
            <ul className="mt-2 space-y-1 text-sm">
              {threadSummary.points.map((point) => (
                <li key={point} className="flex gap-2">
                  <span aria-hidden="true" className="text-muted-foreground">
                    •
                  </span>
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <h1 className="text-xl font-semibold">{message.subject || t('inbox.noSubject')}</h1>
        <div className="mt-2 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{senderLabel(t, message)}</span>
          {message.from?.address && message.from.name && (
            <span className="ml-2">&lt;{message.from.address}&gt;</span>
          )}
          <span className="ml-3">{new Date(message.date).toLocaleString(language)}</span>
        </div>
        {message.to.length > 0 && (
          <div className="mt-1 text-xs text-muted-foreground">
            {t('inbox.toLabel')}{' '}
            {message.to.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ')}
          </div>
        )}
      </header>
      {message.bodyHtml ? (
        // Iframe scrolls its own content — give it the full remaining space.
        <div className="min-h-0 flex-1">
          <SandboxedHtmlFrame
            iframeTitle={t('inbox.emailBodyTitle')}
            html={message.bodyHtml}
            attachments={message.inlineAttachments}
            loadRemoteImages={loadRemoteImages}
            onShortcut={compose ? null : runReaderShortcut}
          />
        </div>
      ) : message.bodyText ? (
        <div className="flex-1 overflow-auto p-6">
          <pre className="font-sans text-sm whitespace-pre-wrap">{message.bodyText}</pre>
        </div>
      ) : (
        <div className="flex-1 p-6">
          <p className="text-sm text-muted-foreground">{t('inbox.emptyBody')}</p>
        </div>
      )}
      <ComposeDialog
        open={compose !== null}
        onOpenChange={(open) => {
          if (!open) setCompose(null)
        }}
        mode={compose?.mode ?? 'reply'}
        source={message}
        accounts={accounts}
        defaultAccountId={message.accountId}
        initialAiPromptOpen={compose?.aiPromptOpen ?? false}
      />
    </article>
  )
}

/**
 * Render an email HTML body inside a fully isolated sandboxed iframe.
 *
 * Defenses (see also `lib/sanitize-email.ts`):
 *  - `sandbox=""` + explicit `allow-scripts allow-popups
 *    allow-popups-to-escape-sandbox`: unique origin, no forms, no top-nav.
 *    The document's CSP only allows our inline shortcut bridge script. Link
 *    clicks become window-open events, which Electron's
 *    `setWindowOpenHandler` in main routes to `shell.openExternal`.
 *  - `srcdoc`: the document has an opaque origin; it can't touch the parent
 *    `window.api` even if a script somehow slipped through.
 *  - CSP + DOMPurify inside `buildSanitizedEmailDocument` do the rest.
 *
 * The frame fills its container and scrolls internally — sandboxed `srcdoc`
 * iframes have an opaque origin in Chromium, so the parent can't read
 * `contentDocument` to size the frame to its content (the previous attempt
 * left every email at the iframe's default 150 px height).
 */
function SandboxedHtmlFrame({
  iframeTitle,
  html,
  attachments,
  loadRemoteImages,
  onShortcut
}: {
  iframeTitle: string
  html: string
  attachments: MessageWithBody['inlineAttachments']
  loadRemoteImages: boolean
  onShortcut?: ((shortcut: ReaderShortcut) => void) | null
}): React.JSX.Element {
  const { resolved: theme } = useTheme()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const srcDoc = useMemo(
    () => buildSanitizedEmailDocument(html, attachments, { loadRemoteImages, theme }),
    [html, attachments, loadRemoteImages, theme]
  )

  useEffect(() => {
    if (!onShortcut) return
    const shortcutHandler = onShortcut
    function onMessage(event: MessageEvent): void {
      if (event.source !== frameRef.current?.contentWindow) return
      if (
        !event.data ||
        typeof event.data !== 'object' ||
        event.data.type !== 'openmail:email-shortcut' ||
        typeof event.data.key !== 'string'
      ) {
        return
      }
      const key = event.data.key.toLowerCase()
      if (key === 'e') {
        shortcutHandler('primaryAction')
      } else if (key === 'r') {
        shortcutHandler('replyAll')
      } else if (key === 'f') {
        shortcutHandler('forward')
      } else if (key === 'i') {
        shortcutHandler('replyAllWithAi')
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onShortcut])

  return (
    <iframe
      ref={frameRef}
      title={iframeTitle}
      // Scripts run in an opaque origin with a CSP nonce that only whitelists
      // our shortcut bridge. Popups still route externally via main.
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      srcDoc={srcDoc}
      className="block h-full w-full border-0 bg-transparent"
      style={{ colorScheme: theme }}
    />
  )
}
