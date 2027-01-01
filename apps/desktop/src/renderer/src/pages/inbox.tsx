import {
  type Account,
  type AiAnalysisProgress,
  type AiDigestResult,
  type AiThreadSummary,
  accountDisplayName,
  type Category,
  type CompletedBatch,
  isAiUsable,
  type Mailbox,
  type MailView,
  type Message,
  type MessagesQuery,
  type MessageWithBody,
  type PendingArchiveBatch,
  SENDER_GROUPING_DEFAULT,
  type SenderGroupingConfig
} from '@shared/settings'
import type { SmartBoardItem } from '@shared/smart-boards'
import {
  AlertCircleIcon,
  ArchiveRestoreIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CornerUpLeftIcon,
  CornerUpRightIcon,
  FilterIcon,
  FlagIcon,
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
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ComposeDialog, type ComposeMode } from '@/components/compose-dialog'
import { MailSyncControl } from '@/components/mail-sync-control'
import { SmartBoardCode, VerificationCodeBox } from '@/components/smart-board-code'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useDelayedPending } from '@/hooks/use-delayed-pending'
import { messageKey, useMailMessages } from '@/hooks/use-mail-messages'
import { categoryIconComponent } from '@/lib/category-icon'
import { type TFunction, useI18n, useT } from '@/lib/i18n'
import { useMailSyncSelection } from '@/lib/mail-sync'
import { mailboxDisplayName } from '@/lib/mailbox-display'
import { dismissNotification, notify } from '@/lib/notifications'
import { buildSanitizedEmailDocument } from '@/lib/sanitize-email'
import {
  buildSenderGroups,
  buildSenderItemSequence,
  type SenderGroup,
  type SenderListItem,
  senderAddress,
  senderAvatarColor,
  senderInitials,
  senderStackDepth
} from '@/lib/sender-grouping'
import { boardDeadline } from '@/lib/smart-board-display'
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

type MessageSelection = {
  accountId: string
  folder: Message['folder']
  uid: number
  uidValidity?: number
}

type ReaderRequestState =
  | { key: string; status: 'loading' }
  | { key: string; status: 'ready' }
  | { key: string; status: 'missing' }
  | { key: string; status: 'failed'; error: unknown }

type SenderPane = {
  address: string
  open: boolean
  selection: MessageSelection | null
}

function isSameMessage(
  selection: MessageSelection | null,
  message: Pick<Message, 'accountId' | 'folder' | 'uid'>
): boolean {
  return (
    selection !== null &&
    selection.accountId === message.accountId &&
    selection.folder === message.folder &&
    selection.uid === message.uid
  )
}

function rowKey(message: Pick<Message, 'accountId' | 'folder' | 'uid'>): string {
  return `${message.accountId}:${message.folder}:${message.uid}`
}

function compareMessageOrder(
  left: Pick<Message, 'accountId' | 'uidValidity' | 'uid' | 'date'>,
  right: Pick<Message, 'accountId' | 'uidValidity' | 'uid' | 'date'>
): number {
  if (left.date !== right.date) return right.date - left.date
  if (left.accountId !== right.accountId) return left.accountId < right.accountId ? -1 : 1
  if (left.uidValidity !== right.uidValidity) return left.uidValidity - right.uidValidity
  return right.uid - left.uid
}

/**
 * Keep a currently-open message in a filtered list after its metadata changes.
 * SQLite returns the list ordered by date, account, uid validity and uid, so
 * reinserting the pinned row at the same sort position avoids list jumps.
 */
function retainPinnedMessage(messages: Message[], pinned: Message | null): Message[] {
  if (!pinned || messages.some((message) => isSameMessage(pinned, message))) return messages
  return [...messages, pinned].sort(compareMessageOrder)
}

const NEAR_LIST_TOP = 18

type MailScrollAnchor = {
  view: 'root' | 'sender'
  scroller: HTMLDivElement
  scrollTop: number
  focused: HTMLElement | null
  rows: { key: string; representative: string | undefined; offset: number; date: number }[]
}

type MailScrollContext = { date: number }

function captureMailAnchor(
  scroller: HTMLDivElement | null,
  view: MailScrollAnchor['view']
): MailScrollAnchor | null {
  if (!scroller || scroller.scrollTop <= NEAR_LIST_TOP) return null
  const { top, bottom } = scroller.getBoundingClientRect()
  const active = document.activeElement
  const focused = active instanceof HTMLElement && scroller.contains(active) ? active : null
  const rows: MailScrollAnchor['rows'] = []
  let belowViewport = 0
  for (const row of scroller.querySelectorAll<HTMLElement>('[data-mail-anchor]')) {
    const bounds = row.getBoundingClientRect()
    if (bounds.bottom <= top || !row.dataset.mailAnchor) continue
    if (bounds.top >= bottom && ++belowViewport > 4) break
    rows.push({
      key: row.dataset.mailAnchor,
      representative: row.dataset.mailRepresentative,
      offset: bounds.top - top,
      date: Number(row.dataset.mailDate)
    })
  }
  return { view, scroller, scrollTop: scroller.scrollTop, focused, rows }
}

function MailListPlaceholder({
  label,
  visible
}: {
  label: string
  visible: boolean
}): React.JSX.Element {
  return (
    <div className="mail-list-placeholder" role="status">
      <span className={visible ? 'mail-placeholder-label' : 'sr-only'}>{label}</span>
      {visible &&
        ['first', 'second', 'third', 'fourth'].map((key) => (
          <div key={key} aria-hidden="true" className="mail-placeholder-row">
            <span />
            <span />
            <span />
          </div>
        ))}
    </div>
  )
}

function messageElementId(
  message: Pick<Message, 'accountId' | 'folder' | 'uidValidity' | 'uid'>,
  inSenderPane = false
): string {
  return `${inSenderPane ? 'sender-' : ''}message-${message.accountId}-${message.folder}-${message.uidValidity}-${message.uid}`
}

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

function recipientLabel(t: TFunction, message: Message): string {
  const names = message.to
    .map((address) => address.name || address.address)
    .filter((name): name is string => Boolean(name))
  return names.length > 0 ? names.join(', ') : t('inbox.unknownRecipient')
}

function mailViewTitle(
  t: TFunction,
  view: MailView,
  accountLabel: string,
  accountScoped: boolean,
  multiAccount: boolean
): string {
  switch (view) {
    case 'inbox':
      return accountScoped
        ? t('inbox.titleInbox', { account: accountLabel })
        : multiAccount
          ? t('nav.allInboxes')
          : t('nav.inbox')
    case 'unread':
      return accountScoped
        ? t('inbox.titleUnread', { account: accountLabel })
        : multiAccount
          ? t('nav.allUnread')
          : t('nav.unread')
    case 'flagged':
      return accountScoped
        ? t('inbox.titleFlagged', { account: accountLabel })
        : multiAccount
          ? t('nav.allFlagged')
          : t('nav.flagged')
    case 'drafts':
      return accountScoped
        ? t('inbox.titleDrafts', { account: accountLabel })
        : multiAccount
          ? t('nav.allDrafts')
          : t('nav.drafts')
    case 'sent':
      return accountScoped
        ? t('inbox.titleSent', { account: accountLabel })
        : multiAccount
          ? t('nav.allSent')
          : t('nav.sent')
  }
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
  /** The five standard mailbox views (inbox/unread/flagged/drafts/sent). */
  mailScoped?: boolean
  mailView?: MailView
  /** A native account folder opened from the per-account sidebar section. */
  mailboxPath?: string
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
  /** The "Important" bucket — messages the AI flagged as high priority. */
  importantScoped?: boolean
  /** The "Needs reply" bucket — messages the AI flagged as awaiting an answer. */
  needsReplyScoped?: boolean
  /** The "Verification codes" bucket — locally detected OTP mail. */
  verificationScoped?: boolean
}

export function InboxPage({
  accountScoped = false,
  mailScoped = false,
  mailView = 'inbox',
  mailboxPath,
  categoryScoped = false,
  otherScoped = false,
  importantScoped = false,
  needsReplyScoped = false,
  verificationScoped = false
}: Props): React.JSX.Element {
  const { t, language, errorMessage } = useI18n()
  const locale = language
  const params = useParams<{ accountId?: string; id?: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedAccount = searchParams.get('messageAccount')
  const linkedUid = searchParams.get('messageUid')
  const linkedUidValidity = searchParams.get('messageUidValidity')
  const accountId = accountScoped ? params.accountId : undefined
  const categoryId = categoryScoped ? params.id : undefined
  const [accounts, setAccounts] = useState<Account[]>([])
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [allowUncategorized, setAllowUncategorized] = useState(true)
  /** Whether the AI endpoint is configured, so AI-only affordances stay hidden. */
  const [aiReady, setAiReady] = useState(false)
  const [rootSelection, setRootSelection] = useState<MessageSelection | null>(null)
  const [senderPane, setSenderPane] = useState<SenderPane | null>(null)
  const senderView = senderPane?.open === true
  const senderPaneAddress = senderPane?.address ?? null
  const selected = senderView ? senderPane.selection : rootSelection
  const setSelected = useCallback(
    (selection: MessageSelection | null) => {
      if (senderView) {
        setSenderPane((pane) => (pane?.open ? { ...pane, selection } : pane))
      } else {
        setRootSelection(selection)
      }
    },
    [senderView]
  )
  const [unreadOnly, setUnreadOnly] = useState(false)
  // Messages currently animating out of the list. We hold on to them with
  // a CSS height+opacity transition before firing the IPC call, so the row
  // visually collapses instead of popping out when the refetch drops it.
  const [exitingKeys, setExitingKeys] = useState<Set<string>>(() => new Set())
  const isMountedRef = useRef(true)
  const rootListRef = useRef<HTMLDivElement>(null)
  const rootListboxRef = useRef<HTMLDivElement>(null)
  const senderListRef = useRef<HTMLDivElement>(null)
  const backButtonRef = useRef<HTMLButtonElement>(null)
  const rootOriginRef = useRef<{ address: string; itemId: string; scrollTop: number } | null>(null)
  const shouldFocusSelectedRef = useRef(false)
  const lastRevealedSelectionRef = useRef<string | null>(null)
  const pendingAnchors = useRef<MailScrollAnchor[]>([])
  const rootScrollContextRef = useRef<MailScrollContext | null>(null)
  const senderScrollContextRef = useRef<MailScrollContext | null>(null)
  const messageSnapshotsRef = useRef<Map<string, Message>>(new Map())
  const processedArrivalsRef = useRef<Set<string>>(new Set())
  const [rootNew, setRootNew] = useState<ReadonlySet<string>>(() => new Set())
  const [senderNew, setSenderNew] = useState<ReadonlySet<string>>(() => new Set())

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
    window.api.mailboxes.list().then((list) => {
      if (isMountedRef.current) setMailboxes(list)
    })
  }, [])

  useEffect(() => {
    window.api.settings.get().then((s) => {
      if (isMountedRef.current) {
        setCategories(s.categories)
        setAllowUncategorized(s.allowUncategorized)
        const aiEnabled = isAiUsable(s)
        setAiReady(aiEnabled && s.aiFeatures.categorize)
        setDigestFeatureOn(aiEnabled && s.aiFeatures.digest)
        setSenderGrouping(s.senderGrouping)
      }
    })
  }, [])

  const buildQuery = useCallback((): MessagesQuery => {
    const query: MessagesQuery = { accountId, limit: 1000 }
    if (mailboxPath) {
      query.mailboxPath = mailboxPath
    } else if (categoryId) {
      query.categoryId = categoryId
    } else if (otherScoped) {
      query.other = true
    } else if (importantScoped) {
      query.important = true
    } else if (needsReplyScoped) {
      query.needsReply = true
    } else if (verificationScoped) {
      query.verification = true
    } else if (mailScoped && (mailView === 'sent' || mailView === 'drafts')) {
      query.folder = mailView
    } else if (mailScoped && mailView === 'unread') {
      query.unread = true
    } else if (mailScoped && mailView === 'flagged') {
      query.flagged = true
    } else {
      query.inbox = true
    }
    return query
  }, [
    accountId,
    mailboxPath,
    categoryId,
    otherScoped,
    importantScoped,
    needsReplyScoped,
    verificationScoped,
    mailScoped,
    mailView
  ])

  const query = useMemo(buildQuery, [buildQuery])
  const captureAnchors = useCallback(() => {
    const rootAnchor = captureMailAnchor(rootListRef.current, 'root')
    const senderAnchor = captureMailAnchor(senderListRef.current, 'sender')
    pendingAnchors.current = [rootAnchor, senderAnchor].filter((anchor) => anchor !== null)
    rootScrollContextRef.current = rootAnchor?.rows[0] ? { date: rootAnchor.rows[0].date } : null
    senderScrollContextRef.current = senderAnchor?.rows[0]
      ? { date: senderAnchor.rows[0].date }
      : null
  }, [])
  const {
    messages,
    error: listError,
    arrivals,
    acknowledgeArrivals,
    reload: loadMessages
  } = useMailMessages(query, captureAnchors)

  useLayoutEffect(() => {
    const previous = messageSnapshotsRef.current
    const next = new Map<string, Message>()
    if (messages) {
      for (const message of messages) next.set(rowKey(message), message)
    }
    for (const selection of [rootSelection, senderPane?.selection]) {
      if (!selection) continue
      const key = rowKey(selection)
      if (next.has(key)) continue
      const cached = previous.get(key)
      if (cached) next.set(key, cached)
    }
    messageSnapshotsRef.current = next
  }, [messages, rootSelection, senderPane?.selection])

  const [mailboxSyncError, setMailboxSyncError] = useState<string | null>(null)
  const [nativeMailboxSyncing, setNativeMailboxSyncing] = useState(Boolean(mailboxPath))

  const runMailboxSync = useCallback(async (): Promise<void> => {
    if (!mailboxPath || !accountId) return
    setNativeMailboxSyncing(true)
    setMailboxSyncError(null)
    try {
      await window.api.mailboxes.sync(accountId, mailboxPath)
      if (isMountedRef.current) loadMessages()
    } catch (error) {
      if (isMountedRef.current) setMailboxSyncError(errorMessage(error))
    } finally {
      if (isMountedRef.current) setNativeMailboxSyncing(false)
    }
  }, [accountId, errorMessage, loadMessages, mailboxPath])

  useEffect(() => {
    if (mailboxPath) void runMailboxSync()
  }, [mailboxPath, runMailboxSync])

  useLayoutEffect(() => {
    void query
    rootOriginRef.current = null
    lastRevealedSelectionRef.current = null
    pendingAnchors.current = []
    rootScrollContextRef.current = null
    senderScrollContextRef.current = null
    messageSnapshotsRef.current = new Map()
    processedArrivalsRef.current = new Set()
    shouldFocusSelectedRef.current = false
    if (rootListRef.current) rootListRef.current.scrollTop = 0
    setRootSelection(null)
    setSenderPane(null)
    setUnreadOnly(false)
    setRootNew(new Set())
    setSenderNew(new Set())
  }, [query])

  useEffect(() => {
    if (!messages || !linkedAccount || !linkedUid) return
    const uid = Number(linkedUid)
    if (!Number.isFinite(uid)) return
    const uidValidity = linkedUidValidity === null ? null : Number(linkedUidValidity)
    const target = messages.find(
      (message) =>
        message.accountId === linkedAccount &&
        message.uid === uid &&
        (uidValidity === null ||
          !Number.isFinite(uidValidity) ||
          message.uidValidity === uidValidity)
    )
    if (!target) return
    setSenderPane(null)
    setRootSelection({
      accountId: target.accountId,
      folder: target.folder,
      uid: target.uid,
      uidValidity: target.uidValidity
    })
    setUnreadOnly(false)
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.delete('messageAccount')
        next.delete('messageUid')
        next.delete('messageUidValidity')
        return next
      },
      { replace: true }
    )
  }, [linkedAccount, linkedUid, linkedUidValidity, messages, setSearchParams])

  useEffect(() => {
    if (!messages || exitingKeys.size === 0) return
    const currentKeys = new Set(messages.map(rowKey))
    setExitingKeys((previous) => {
      const next = new Set([...previous].filter((key) => currentKeys.has(key)))
      return next.size === previous.size ? previous : next
    })
  }, [messages, exitingKeys.size])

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
  const currentMailbox = mailboxPath
    ? mailboxes.find((mailbox) => mailbox.accountId === accountId && mailbox.path === mailboxPath)
    : undefined
  const accountLabel = currentAccount ? accountDisplayName(currentAccount) : t('nav.inbox')
  const multiAccount = accounts.length > 1
  const unreadView = mailScoped && mailView === 'unread'
  const readOnlyFolder =
    Boolean(mailboxPath) || (mailScoped && (mailView === 'drafts' || mailView === 'sent'))
  const showUnreadToggle = !readOnlyFolder && !(mailScoped && mailView === 'unread')
  const headerTitle = mailboxPath
    ? currentMailbox
      ? mailboxDisplayName(currentMailbox, t)
      : mailboxDisplayName({ path: mailboxPath }, t)
    : categoryId
      ? (currentCategory?.name ?? t('inbox.unknownCategory'))
      : otherScoped
        ? allowUncategorized
          ? t('nav.other')
          : t('nav.inbox')
        : importantScoped
          ? t('inbox.titleImportant')
          : needsReplyScoped
            ? t('inbox.titleNeedsReply')
            : verificationScoped
              ? t('inbox.titleVerification')
              : mailScoped
                ? mailViewTitle(t, mailView, accountLabel, Boolean(accountId), multiAccount)
                : t('nav.inbox')
  // The renderer tracks the currently-undoable local/server action and its
  // toast so Cmd+Z and the Undo button have a concrete inverse to fire.
  const activeActionRef = useRef<{
    toastId: string | number
    selectionBefore: MessageSelection | null
    undo: () => void
  } | null>(null)

  const rootMessages = useMemo(() => {
    if (!messages) return null
    if (!unreadView) return messages
    const cached = rootSelection
      ? messageSnapshotsRef.current.get(rowKey(rootSelection))
      : undefined
    return retainPinnedMessage(messages, cached && !cached.seen ? { ...cached, seen: true } : null)
  }, [messages, rootSelection, unreadView])

  const visibleMessages = useMemo(() => {
    if (!rootMessages) return null
    if (!unreadOnly || readOnlyFolder) return rootMessages
    // Pin the currently-selected message so it doesn't vanish the moment the
    // reader marks it as seen — it should stay visible until the user picks a
    // different message (at which point the filter can legitimately drop it).
    return rootMessages.filter((m) => !m.seen || isSameMessage(rootSelection, m))
  }, [rootMessages, unreadOnly, readOnlyFolder, rootSelection])
  const syncFolder = query.folder ?? 'inbox'
  const plainFolder =
    mailScoped && !mailboxPath && !unreadOnly && (mailView === 'inbox' || readOnlyFolder)
  // The list only needs first-sync flags. Per-batch counts stay
  // in the header, so changing those counts cannot repaint every mail row.
  const mailboxState = useMailSyncSelection((snapshot) => {
    if (!snapshot) return 'unknown'
    const folders = snapshot.accounts
      .filter((account) => !accountId || account.accountId === accountId)
      .map((account) => account.folders[syncFolder])
    if (folders.length === 0) return 'no-accounts'
    if (
      folders.some(
        ({ phase, lastSuccessfulAt }) =>
          !lastSuccessfulAt && (phase === 'idle' || phase === 'checking' || phase === 'receiving')
      )
    )
      return 'first-fetch'
    if (folders.some(({ phase, lastSuccessfulAt }) => phase === 'failed' && !lastSuccessfulAt)) {
      return 'first-failed'
    }
    return 'ready'
  })
  const hasAccounts =
    mailboxState === 'unknown' ? accounts.length > 0 : mailboxState !== 'no-accounts'
  const waitingForFirstFetch = plainFolder && mailboxState === 'first-fetch'
  const firstFetchFailed = plainFolder && mailboxState === 'first-failed'
  const listWaiting =
    visibleMessages === null ||
    nativeMailboxSyncing ||
    (waitingForFirstFetch && visibleMessages.length === 0)
  const listFailed = listError || mailboxSyncError !== null
  const showListPlaceholder = useDelayedPending(listWaiting && !listFailed)

  const [analysis, setAnalysis] = useState<AiAnalysisProgress | null>(null)
  const analysisOperation = useRef<string | null>(null)
  const analyzing = analysis?.status === 'queued' || analysis?.status === 'running'
  useEffect(
    () =>
      window.api.ai.onAnalysisProgress((operation, progress) => {
        if (analysisOperation.current !== operation) return
        setAnalysis(progress)
        if (progress.status === 'finished' || progress.status === 'cancelled') {
          analysisOperation.current = null
        }
      }),
    []
  )

  async function handleAnalyzeAll(): Promise<void> {
    if (!messages?.length || analysisOperation.current) return
    const operation = crypto.randomUUID()
    analysisOperation.current = operation
    setAnalysis({ status: 'queued', total: messages.length, succeeded: 0, failed: 0 })
    try {
      const result = await window.api.ai.reanalyze({ query }, operation)
      if (result.queued === 0 && analysisOperation.current === operation) {
        analysisOperation.current = null
        setAnalysis(null)
      }
    } catch (err) {
      if (analysisOperation.current === operation) {
        analysisOperation.current = null
        setAnalysis(null)
        notify.failed(errorMessage(err))
      }
    }
  }

  // --- Catch-up digest ------------------------------------------------------
  // On-demand summary of the bucket on screen. Lives above the message list
  // so it reads as "here's the gist of this view", and collapses to a button
  // when there's nothing to show (empty bucket / feature off / error).
  const [digest, setDigest] = useState<AiDigestResult | null>(null)
  const [digesting, setDigesting] = useState(false)
  const [digestError, setDigestError] = useState<string | null>(null)
  const [digestOpen, setDigestOpen] = useState(true)
  const [digestFeatureOn, setDigestFeatureOn] = useState(false)
  const [senderGrouping, setSenderGrouping] =
    useState<SenderGroupingConfig>(SENDER_GROUPING_DEFAULT)
  const [savingGrouping, setSavingGrouping] = useState(false)
  const currentQuery = useRef(query)
  useLayoutEffect(() => {
    currentQuery.current = query
    analysisOperation.current = null
    setAnalysis(null)
    setDigest(null)
    setDigestError(null)
    setDigesting(false)
  }, [query])

  const toggleSenderGrouping = useCallback(
    async (patch: Partial<SenderGroupingConfig>): Promise<void> => {
      if (savingGrouping) return
      const next = { ...senderGrouping, ...patch }
      setSavingGrouping(true)
      setSenderGrouping(next)
      try {
        const saved = await window.api.settings.setSenderGrouping(next)
        if (isMountedRef.current) setSenderGrouping(saved.senderGrouping)
      } catch (err) {
        if (isMountedRef.current) setSenderGrouping(senderGrouping)
        notify.failed(errorMessage(err))
      } finally {
        if (isMountedRef.current) setSavingGrouping(false)
      }
    },
    [senderGrouping, savingGrouping, errorMessage]
  )

  const groupingAllowed =
    !readOnlyFolder && !importantScoped && !needsReplyScoped && !verificationScoped
  const groupingEnabled = senderGrouping.enabled && groupingAllowed
  const disabledSenderSet = useMemo(
    () => new Set(senderGrouping.disabledSenders),
    [senderGrouping.disabledSenders]
  )

  const senderGroups = useMemo(() => {
    if (!groupingEnabled || !visibleMessages) return []
    return buildSenderGroups(visibleMessages, (message) => senderLabel(t, message))
  }, [groupingEnabled, visibleMessages, t])

  const senderItemSequence = useMemo((): SenderListItem[] => {
    if (!visibleMessages) return []
    return buildSenderItemSequence({
      messages: visibleMessages,
      groups: senderGroups,
      groupingEnabled,
      disabledSenders: disabledSenderSet,
      keyFor: messageKey
    })
  }, [visibleMessages, groupingEnabled, senderGroups, disabledSenderSet])

  const rootMessageItems = useMemo(
    () => senderItemSequence.filter((item) => item.kind !== 'disabled-group'),
    [senderItemSequence]
  )
  const visibleMessageSequence = useMemo(
    () =>
      rootMessageItems.map((item) => (item.kind === 'group' ? item.group.latest : item.message)),
    [rootMessageItems]
  )

  const drilldownMessages = useMemo(() => {
    if (senderPaneAddress === null || messages === null) return []
    let source = messages
    if (unreadView && senderPane?.selection) {
      const cached = messageSnapshotsRef.current.get(rowKey(senderPane.selection))
      if (cached && !cached.seen) {
        source = retainPinnedMessage(messages, { ...cached, seen: true })
      }
    }
    return source.filter((message) => senderAddress(message) === senderPaneAddress)
  }, [senderPane?.selection, senderPaneAddress, messages, unreadView])
  const listSequence = senderView ? drilldownMessages : visibleMessageSequence
  const rootSelectedIndex = useMemo(
    () =>
      rootSelection === null
        ? -1
        : rootMessageItems.findIndex((item) =>
            item.kind === 'group'
              ? item.group.messages.some((message) => isSameMessage(rootSelection, message))
              : isSameMessage(rootSelection, item.message)
          ),
    [rootMessageItems, rootSelection]
  )
  const senderSelectedIndex = useMemo(
    () =>
      drilldownMessages.findIndex((message) =>
        isSameMessage(senderPane?.selection ?? null, message)
      ),
    [drilldownMessages, senderPane?.selection]
  )
  const selectedIndex = senderView ? senderSelectedIndex : rootSelectedIndex
  const rootActiveMessageId =
    rootSelectedIndex >= 0 ? messageElementId(visibleMessageSequence[rootSelectedIndex]) : undefined
  const senderActiveMessageId =
    senderSelectedIndex >= 0
      ? messageElementId(drilldownMessages[senderSelectedIndex], true)
      : undefined
  const activeMessageId = senderView ? senderActiveMessageId : rootActiveMessageId

  useLayoutEffect(() => {
    const anchors = pendingAnchors.current
    pendingAnchors.current = []
    const freshArrivals = new Set<string>()
    for (const id of arrivals) {
      if (processedArrivalsRef.current.has(id)) continue
      processedArrivalsRef.current.add(id)
      freshArrivals.add(id)
    }
    for (const { view, scroller, scrollTop, rows, focused } of anchors) {
      if (!scroller.isConnected || Math.abs(scroller.scrollTop - scrollTop) > 2) continue
      const top = scroller.getBoundingClientRect().top
      for (const row of rows) {
        const replacement = scroller.querySelector<HTMLElement>(
          `[data-mail-anchor="${CSS.escape(row.key)}"]`
        )
        if (replacement && replacement.dataset.mailRepresentative === row.representative) {
          scroller.scrollTop += replacement.getBoundingClientRect().top - top - row.offset
          break
        }
      }
      if (view === 'root' && rootOriginRef.current) {
        rootOriginRef.current.scrollTop = scroller.scrollTop
      }
      if (focused?.isConnected && document.activeElement === document.body) {
        focused.focus({ preventScroll: true })
      }
    }
    if (freshArrivals.size > 0) {
      const rootContext = rootScrollContextRef.current
      if (rootContext && (rootListRef.current?.scrollTop ?? 0) > NEAR_LIST_TOP) {
        const above = visibleMessages
          ?.filter(
            (message) => message.date >= rootContext.date && freshArrivals.has(messageKey(message))
          )
          .map(messageKey)
        if (above?.length) setRootNew((previous) => new Set([...previous, ...above]))
      }
      const senderContext = senderScrollContextRef.current
      if (
        senderPaneAddress !== null &&
        senderContext &&
        (senderListRef.current?.scrollTop ?? 0) > NEAR_LIST_TOP
      ) {
        const above = drilldownMessages
          .filter(
            (message) =>
              message.date >= senderContext.date && freshArrivals.has(messageKey(message))
          )
          .map(messageKey)
        if (above.length) setSenderNew((previous) => new Set([...previous, ...above]))
      }
    }
    if (arrivals.size > 0) acknowledgeArrivals(arrivals)
  }, [arrivals, acknowledgeArrivals, visibleMessages, drilldownMessages, senderPaneAddress])

  const rootNewCount = useMemo(
    () =>
      rootNew.size > 0
        ? (visibleMessages?.filter((message) => rootNew.has(messageKey(message))).length ?? 0)
        : 0,
    [rootNew, visibleMessages]
  )
  const senderNewCount = useMemo(
    () =>
      senderNew.size > 0
        ? drilldownMessages.filter((message) => senderNew.has(messageKey(message))).length
        : 0,
    [senderNew, drilldownMessages]
  )

  function showNewMail(sender: boolean): void {
    const scroller = sender ? senderListRef.current : rootListRef.current
    const setNew = sender ? setSenderNew : setRootNew
    const listbox = sender ? scroller : rootListboxRef.current
    if (scroller) scroller.scrollTop = 0
    setNew(new Set())
    listbox?.focus({ preventScroll: true })
  }

  async function handleDigest(): Promise<void> {
    if (digesting) return
    setDigesting(true)
    setDigestError(null)
    try {
      const result = await window.api.ai.digest({ query })
      if (!isMountedRef.current || currentQuery.current !== query) return
      if (result.points.length > 0) setDigest(result)
      setDigestOpen(true)
    } catch (err) {
      if (isMountedRef.current && currentQuery.current === query) setDigestError(errorMessage(err))
    } finally {
      if (isMountedRef.current && currentQuery.current === query) setDigesting(false)
    }
  }

  async function handleCopyVerificationCode(message: Message): Promise<void> {
    const code = message.verificationCode
    if (!code) return
    try {
      await window.api.app.copyText(code)
      if (message.folder === 'inbox' && !message.seen) {
        await window.api.messages.setSeen(message.accountId, message.uid, true, message.folder)
      }
      notify.completed(t('inbox.codeCopied'))
    } catch (err) {
      notify.failed(errorMessage(err))
    }
  }

  const selectMessageAtIndex = useCallback(
    (index: number, options?: { focus?: boolean }) => {
      const nextMessage = listSequence[index]
      if (!nextMessage) return
      shouldFocusSelectedRef.current = options?.focus ?? false
      setSelected({
        accountId: nextMessage.accountId,
        folder: nextMessage.folder,
        uid: nextMessage.uid
      })
    },
    [listSequence, setSelected]
  )

  const undoActiveBatch = useCallback((): void => {
    const active = activeActionRef.current
    if (!active) return
    activeActionRef.current = null
    dismissNotification(active.toastId)
    if (active.selectionBefore) setSelected(active.selectionBefore)
    // Clear exit animations so the restored rows slide back in at full height
    // instead of being left in the collapsed state.
    setExitingKeys(new Set())
    active.undo()
  }, [setSelected])

  const enqueueMessageAction = useCallback(
    async (
      mode: MessageAction,
      entries: { accountId: string; uid: number; subject: string | null }[],
      selectionBefore: MessageSelection | null
    ): Promise<void> => {
      if (entries.length === 0) return

      const previousToast = activeActionRef.current?.toastId
      activeActionRef.current = null
      if (previousToast !== undefined) dismissNotification(previousToast)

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
              notify.failed(errorMessage(err))
            })
            return
          }
          const inverse =
            mode === 'complete'
              ? window.api.messages.uncomplete(entriesArg)
              : window.api.messages.complete(entriesArg)
          inverse.catch((err) => notify.failed(errorMessage(err)))
        }
        const toastId = notify.completed(label, {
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
        setExitingKeys((previous) => {
          const next = new Set(previous)
          for (const entry of entries) next.delete(rowKey({ ...entry, folder: 'inbox' }))
          return next
        })
        notify.failed(
          mode === 'complete' ? t('inbox.toastCompleteFailed') : t('inbox.toastMoveFailed'),
          {
            action: {
              label: t('common.retry'),
              onClick: () => void enqueueMessageAction(mode, entries, selectionBefore)
            }
          }
        )
      }
    },
    [undoActiveBatch, errorMessage, t]
  )

  const handleMessageAction = useCallback(
    (
      action: MessageAction,
      message: Pick<
        Message,
        'accountId' | 'folder' | 'uid' | 'subject' | 'archivedAt' | 'completedAt'
      >
    ) => {
      if (message.folder !== 'inbox') return
      if (action === 'complete' && (message.archivedAt !== null || message.completedAt !== null))
        return
      if (action === 'uncomplete' && message.completedAt === null) return
      if (action === 'unarchive' && message.archivedAt === null) return

      // Move selection to a neighbor before the list refetch drops this
      // message, so the reader pane lands on something instead of going blank.
      const selectionBefore = selected
      const index = listSequence.findIndex(
        (entry) =>
          entry.accountId === message.accountId &&
          entry.folder === 'inbox' &&
          entry.uid === message.uid
      )
      if (index >= 0) {
        const neighbor = listSequence[index + 1] ?? listSequence[index - 1] ?? null
        setSelected(
          neighbor
            ? { accountId: neighbor.accountId, folder: neighbor.folder, uid: neighbor.uid }
            : null
        )
      }

      // Mark the row as exiting so the <li>'s grid-rows + opacity transition
      // plays, then fire the IPC after the animation has had time to finish.
      const key = rowKey(message)
      setExitingKeys((prev) => {
        const next = new Set(prev)
        next.add(key)
        return next
      })
      window.setTimeout(() => {
        void enqueueMessageAction(
          action,
          [{ accountId: message.accountId, uid: message.uid, subject: message.subject ?? null }],
          selectionBefore
        )
      }, COMPLETE_ANIMATION_MS)
    },
    [listSequence, selected, setSelected, enqueueMessageAction]
  )

  const handleCompleteAll = useCallback(() => {
    if (!visibleMessages || visibleMessages.length === 0) return
    const targets = visibleMessages.filter(
      (m) => m.folder === 'inbox' && m.archivedAt === null && m.completedAt === null
    )
    if (targets.length === 0) return
    const selectionBefore = selected
    setSelected(null)
    setExitingKeys((prev) => {
      const next = new Set(prev)
      for (const target of targets) next.add(rowKey(target))
      return next
    })
    window.setTimeout(() => {
      void enqueueMessageAction(
        'complete',
        targets.map((m) => ({ accountId: m.accountId, uid: m.uid, subject: m.subject })),
        selectionBefore
      )
    }, COMPLETE_ANIMATION_MS)
  }, [visibleMessages, selected, setSelected, enqueueMessageAction])

  const renderVerificationCode = (message: Message): React.JSX.Element | null => {
    if (!message.isVerification || !message.verificationCode) return null
    return (
      <VerificationCodeBox
        code={message.verificationCode}
        onCopy={() => handleCopyVerificationCode(message)}
      />
    )
  }

  const renderMessageRow = (message: Message, inSenderPane = false): React.JSX.Element => {
    const selection = inSenderPane ? (senderPane?.selection ?? null) : rootSelection
    const isSelected = isSameMessage(selection, message)
    const account = accountById.get(message.accountId)
    const unread = message.folder === 'inbox' && !message.seen
    const isExiting = exitingKeys.has(rowKey(message))
    const subject = message.subject || t('inbox.noSubject')
    const snippet = message.aiSummary || message.snippet
    const codeAction = renderVerificationCode(message)
    const showDetails = !inSenderPane && (!groupingEnabled || message.isVerification)
    const displayName =
      message.folder === 'sent' || message.folder === 'drafts'
        ? recipientLabel(t, message)
        : senderLabel(t, message)
    const open = (row: HTMLDivElement): void => {
      setSelected({ accountId: message.accountId, folder: message.folder, uid: message.uid })
      row.focus({ preventScroll: true })
    }
    return (
      <li
        key={messageKey(message)}
        data-mail-anchor={messageKey(message)}
        data-mail-representative={messageKey(message)}
        data-mail-date={message.date}
        data-mail-arrival={arrivals.has(messageKey(message))}
        className={cn(
          'mail-single-entry grid transition-[grid-template-rows,opacity] duration-200 ease-in-out',
          isExiting ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'
        )}
        inert={isExiting}
      >
        <div className="mail-single-message min-h-0 overflow-hidden" data-selected={isSelected}>
          <div
            id={messageElementId(message, inSenderPane)}
            role="option"
            aria-selected={isSelected}
            tabIndex={isSelected || selection === null ? 0 : -1}
            onClick={(event) => open(event.currentTarget)}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                open(event.currentTarget)
              }
            }}
            className={cn(
              'mail-row-hit grid min-w-0 cursor-default grid-cols-[6px_minmax(0,1fr)_auto] items-start gap-2 px-2.5 py-2 text-left',
              !codeAction && 'min-h-14',
              codeAction && 'pb-0.5'
            )}
          >
            <span
              aria-hidden="true"
              className={cn('mt-1.5 size-1.5 rounded-full', unread && 'mail-unread-dot')}
            />
            <div className="min-w-0">
              {unread && <span className="sr-only">{t('inbox.unread')}</span>}
              <div className="flex items-center gap-1.5">
                <span
                  className={cn('truncate text-[13px]', unread ? 'font-semibold' : 'font-medium')}
                >
                  {inSenderPane ? subject : displayName}
                </span>
                {showDetails && message.flagged && (
                  <FlagIcon
                    aria-label={t('inbox.flagged')}
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                )}
                {showDetails && !importantScoped && message.aiPriority === 'high' && (
                  <FlameIcon
                    aria-label={t('inbox.urgentFlag')}
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                )}
                {showDetails && !needsReplyScoped && message.aiNeedsReply && (
                  <ReplyIcon
                    aria-label={t('inbox.needsReply')}
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                )}
              </div>
              {!inSenderPane && (
                <div
                  className={cn(
                    'truncate text-xs',
                    unread ? 'text-foreground' : 'text-muted-foreground'
                  )}
                >
                  {message.folder === 'drafts' && (
                    <span className="mr-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-amber-700 uppercase dark:text-amber-400">
                      {t('inbox.draftBadge')}
                    </span>
                  )}
                  {subject}
                </div>
              )}
              {snippet && (inSenderPane || showDetails) && (
                <div className="truncate text-[11px] text-muted-foreground">{snippet}</div>
              )}
              {showDetails && groupingAllowed && (
                <MessageMeta
                  message={message}
                  aiReady={aiReady}
                  category={
                    message.categoryId ? (categoryById.get(message.categoryId) ?? null) : null
                  }
                  allowUncategorized={allowUncategorized}
                  account={!accountId ? (account ?? null) : null}
                />
              )}
            </div>
            <time className="pt-0.5 text-[10.5px] whitespace-nowrap text-muted-foreground tabular-nums">
              {formatDate(locale, message.date)}
            </time>
          </div>
          {codeAction && <div className="pb-1.5 pl-6">{codeAction}</div>}
        </div>
      </li>
    )
  }

  const handleSetSenderDisabled = (address: string, disabled: boolean): void => {
    const nextDisabled = disabled
      ? [...senderGrouping.disabledSenders.filter((entry) => entry !== address), address]
      : senderGrouping.disabledSenders.filter((entry) => entry !== address)
    void toggleSenderGrouping({ disabledSenders: nextDisabled })
  }

  const handleOpenSender = (group: SenderGroup): void => {
    rootOriginRef.current = {
      address: group.key,
      itemId: messageElementId(group.latest),
      scrollTop: rootListRef.current?.scrollTop ?? 0
    }
    setSenderPane({
      address: group.key,
      open: true,
      selection: {
        accountId: group.latest.accountId,
        folder: group.latest.folder,
        uid: group.latest.uid
      }
    })
  }

  const handleReturnToRoot = useCallback((): void => {
    setSenderPane((pane) => (pane?.open ? { ...pane, open: false } : pane))
  }, [])

  useLayoutEffect(() => {
    if (!senderView) return
    if (senderListRef.current) senderListRef.current.scrollTop = 0
    setSenderNew(new Set())
    backButtonRef.current?.focus({ preventScroll: true })
  }, [senderView])

  useLayoutEffect(() => {
    const origin = rootOriginRef.current
    if (senderView || !origin) return
    rootOriginRef.current = null
    shouldFocusSelectedRef.current = false
    lastRevealedSelectionRef.current = rootSelection ? `root:${rowKey(rootSelection)}` : null
    const list = rootListRef.current
    if (list) list.scrollTop = origin.scrollTop
    const trigger =
      document.getElementById(`restore-sender-${origin.address}`) ??
      document.getElementById(origin.itemId) ??
      rootListboxRef.current
    trigger?.focus({ preventScroll: true })
  }, [senderView, rootSelection])

  useEffect(() => {
    if (senderView && messages !== null && drilldownMessages.length === 0) handleReturnToRoot()
  }, [senderView, messages, drilldownMessages.length, handleReturnToRoot])

  useEffect(() => {
    if (!senderView) return
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      handleReturnToRoot()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [senderView, handleReturnToRoot])

  const renderSenderGroupRow = (group: SenderGroup): React.JSX.Element => {
    const message = group.latest
    const isSelected = group.messages.some((member) => isSameMessage(rootSelection, member))
    const preview = message.aiSummary || message.snippet || ''
    const codeAction = renderVerificationCode(message)
    const stackDepth = senderStackDepth(group.messages.length)
    return (
      <li
        key={`group:${group.key}`}
        className="mail-sender-stack"
        data-depth={stackDepth}
        data-mail-anchor={`group:${group.key}`}
        data-mail-representative={messageKey(message)}
        data-mail-date={message.date}
        data-mail-arrival={
          arrivals.size > 0 && group.messages.every((member) => arrivals.has(messageKey(member)))
        }
      >
        <div className="mail-sender-card" data-selected={isSelected}>
          <div
            role="option"
            aria-selected={isSelected}
            id={messageElementId(message)}
            tabIndex={isSelected || rootSelection === null ? 0 : -1}
            onClick={() => handleOpenSender(group)}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                handleOpenSender(group)
              }
            }}
            className={cn(
              'mail-row-hit grid cursor-pointer grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-2.5 px-2.5 py-2 text-left',
              codeAction ? 'min-h-[50px] pb-0.5' : 'min-h-[62px]'
            )}
          >
            <SenderAvatar name={group.displayName} address={group.address} unread={group.unread} />
            <div className="min-w-0 flex-1">
              <span
                className={cn(
                  'block truncate text-[13px]',
                  group.unread ? 'font-semibold' : 'font-medium'
                )}
              >
                {group.displayName}
              </span>
              <span className="sr-only">
                {t('inbox.senderGroupingMessageCount', { count: group.messages.length })}
                {group.unread && ` · ${t('inbox.unread')}`}
              </span>
              <div className="truncate text-xs text-muted-foreground">
                <span className={cn(group.unread && 'text-foreground')}>
                  {message.subject || t('inbox.noSubject')}
                </span>
                {preview && ` · ${preview}`}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-0.5 self-start pt-0.5 text-muted-foreground">
              <time className="text-[10.5px] whitespace-nowrap tabular-nums">
                {formatDate(locale, message.date)}
              </time>
              <ChevronRightIcon aria-hidden="true" className="size-3" />
            </div>
          </div>
          {codeAction && <div className="pb-1.5 pl-[52px]">{codeAction}</div>}
        </div>
      </li>
    )
  }

  const renderDisabledGroupHeader = (group: SenderGroup): React.JSX.Element => (
    <li key={`disabled:${group.key}`} className="mail-disabled-header">
      <button
        id={`restore-sender-${group.key}`}
        type="button"
        aria-disabled={savingGrouping}
        onClick={() => {
          if (savingGrouping) return
          handleSetSenderDisabled(group.key, false)
          window.requestAnimationFrame(() => {
            document.getElementById(messageElementId(group.latest))?.focus({ preventScroll: true })
          })
        }}
        className="mail-list-action flex min-h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[11px]"
      >
        <span className="min-w-0 truncate font-medium">{group.displayName}</span>
        <span className="mail-list-accent-text shrink-0 font-semibold">
          {t('inbox.senderGroupingRestore')}
        </span>
      </button>
    </li>
  )

  // Drop exiting keys for rows that are no longer in the list (action
  // committed, refetch dropped them) so the set doesn't grow unbounded.
  useEffect(() => {
    if (!messages) return
    setExitingKeys((prev) => {
      if (prev.size === 0) return prev
      const alive = new Set(messages.map((m) => rowKey(m)))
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
      if (event.defaultPrevented) return
      if (event.target !== event.currentTarget && (event.target as HTMLElement).role !== 'option')
        return
      if (listSequence.length === 0) return

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        const nextIndex =
          selectedIndex < 0 ? 0 : Math.min(selectedIndex + 1, listSequence.length - 1)
        selectMessageAtIndex(nextIndex, { focus: true })
        return
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault()
        const nextIndex =
          selectedIndex < 0 ? listSequence.length - 1 : Math.max(selectedIndex - 1, 0)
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
        selectMessageAtIndex(listSequence.length - 1, { focus: true })
        return
      }

      if ((event.key === 'Enter' || event.key === ' ') && activeMessageId) {
        event.preventDefault()
        document.getElementById(activeMessageId)?.click()
      }
    },
    [listSequence, selectMessageAtIndex, selectedIndex, activeMessageId]
  )

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented) return
      if (event.key.toLowerCase() !== 'e') return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isEditableTarget(event.target)) return
      if (selectedIndex < 0) return
      const current = listSequence[selectedIndex]
      if (!current || current.folder !== 'inbox') return
      event.preventDefault()
      handleMessageAction(primaryActionForMessage(current), current)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [listSequence, selectedIndex, handleMessageAction])

  useEffect(() => {
    if (!selected || !activeMessageId) {
      lastRevealedSelectionRef.current = null
      return
    }
    const selectionKey = `${senderView ? 'sender' : 'root'}:${rowKey(selected)}`
    if (lastRevealedSelectionRef.current === selectionKey && !shouldFocusSelectedRef.current) return

    const selectedItem = document.getElementById(activeMessageId)
    if (!selectedItem) return

    lastRevealedSelectionRef.current = selectionKey
    if (shouldFocusSelectedRef.current) {
      selectedItem.focus({ preventScroll: true })
      shouldFocusSelectedRef.current = false
    }
    selectedItem.scrollIntoView({ block: 'nearest' })
  }, [activeMessageId, selected, senderView])

  const visibleSenderCount = senderGroups.length
  const allMessagesCount = visibleMessages?.length ?? 0
  const listSummary = groupingEnabled
    ? t('inbox.senderGroupingSummary', {
        messages: t('inbox.senderGroupingMessageCount', { count: allMessagesCount }),
        senders: t('inbox.senderGroupingSenderCount', { count: visibleSenderCount })
      })
    : t('inbox.senderGroupingMessageCount', { count: allMessagesCount })
  const senderUnreadCount = drilldownMessages.filter(
    (message) => message.folder === 'inbox' && !message.seen
  ).length
  const senderDisplayName = drilldownMessages[0]
    ? senderLabel(t, drilldownMessages[0])
    : (senderPaneAddress ?? '')
  const selectedPreview = useMemo(() => {
    const source = senderView ? drilldownMessages : visibleMessages
    return source?.find((message) => isSameMessage(selected, message))
  }, [drilldownMessages, selected, senderView, visibleMessages])

  return (
    <ResizablePanelGroup orientation="horizontal" className="h-full">
      <ResizablePanel id="messages" defaultSize="35%" minSize="20%" maxSize="55%">
        <div className="mail-list-stage bg-surface" data-view={senderView ? 'sender' : 'root'}>
          <section className="mail-list-pane mail-list-root" inert={senderView}>
            <header className="drag flex min-h-[58px] shrink-0 items-center justify-between gap-2 px-4">
              <h2
                className="min-w-0 truncate text-lg font-semibold tracking-tight"
                title={headerTitle}
              >
                {headerTitle}
              </h2>
              <div className="flex min-w-0 items-center gap-1">
                {showUnreadToggle && (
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
                )}
                {!readOnlyFolder &&
                  (categoryScoped || otherScoped) &&
                  visibleMessages &&
                  visibleMessages.length > 0 && (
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
                {!readOnlyFolder &&
                  aiReady &&
                  digestFeatureOn &&
                  visibleMessages &&
                  visibleMessages.length > 0 && (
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
                {!readOnlyFolder && aiReady && visibleMessages && visibleMessages.length > 0 && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={handleAnalyzeAll}
                        disabled={analyzing}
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
                {!mailboxPath && (
                  <MailSyncControl
                    key={`${accountId ?? 'all'}:${syncFolder}`}
                    accountId={accountId}
                    folder={syncFolder}
                    hasAccounts={hasAccounts}
                    newMessageCount={rootNewCount}
                    onShowNew={() => showNewMail(false)}
                    dense={
                      !readOnlyFolder &&
                      Boolean(visibleMessages?.length) &&
                      (aiReady || categoryScoped || otherScoped)
                    }
                  />
                )}
                {mailboxPath && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => void runMailboxSync()}
                        disabled={nativeMailboxSyncing}
                        className="no-drag rounded p-1 text-muted-foreground hover:bg-muted disabled:opacity-50"
                        aria-label={t('inbox.refresh')}
                      >
                        {nativeMailboxSyncing ? (
                          <Loader2Icon className="size-4 motion-safe:animate-spin" />
                        ) : (
                          <RefreshCwIcon className="size-4" />
                        )}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>{t('inbox.refresh')}</TooltipContent>
                  </Tooltip>
                )}
              </div>
            </header>
            <div
              ref={rootListRef}
              className="mail-list-scroll"
              onScroll={(event) => {
                if (rootNewCount > 0 && event.currentTarget.scrollTop <= NEAR_LIST_TOP) {
                  setRootNew(new Set())
                }
              }}
            >
              {groupingAllowed && senderItemSequence.length > 0 && (
                <div className="mail-list-summary">
                  <span className="min-w-0 truncate" title={listSummary}>
                    {listSummary}
                  </span>
                  <GroupingSwitch
                    checked={senderGrouping.enabled}
                    label={t('inbox.senderGrouping')}
                    saving={savingGrouping}
                    onToggle={() => void toggleSenderGrouping({ enabled: !senderGrouping.enabled })}
                  />
                </div>
              )}
              {aiReady && analysis && (
                <p role="status" className="mail-list-inline-status">
                  {analysis.status === 'queued'
                    ? t('inbox.analyzeQueued', { count: analysis.total })
                    : analysis.status === 'running'
                      ? t('inbox.analyzeProgress', {
                          done: analysis.succeeded + analysis.failed,
                          total: analysis.total
                        })
                      : analysis.status === 'cancelled'
                        ? t('inbox.analyzeCancelled')
                        : analysis.failed > 0
                          ? t('inbox.analyzePartial', {
                              failed: analysis.failed,
                              succeeded: analysis.succeeded
                            })
                          : t('inbox.analyzeComplete', { count: analysis.succeeded })}
                </p>
              )}
              {digesting && (
                <p role="status" className="mail-list-inline-status">
                  {t('inbox.digesting')}
                </p>
              )}
              {digestError && (
                <div role="alert" className="mail-list-inline-status">
                  <span>{digestError}</span>
                  <button
                    type="button"
                    onClick={handleDigest}
                    className="mail-list-action mail-list-accent-text px-1.5"
                  >
                    {t('common.retry')}
                  </button>
                </div>
              )}
              {digest && digest.points.length > 0 && (
                <div className="mb-3 rounded-xl bg-muted/40 px-3 py-3">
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
              {listFailed && (
                <div className="mail-list-inline-status" role="status">
                  <span>{t('inbox.listLoadFailed')}</span>
                  <button
                    type="button"
                    className="mail-list-action mail-list-accent-text px-1.5"
                    onClick={() => {
                      if (mailboxSyncError) void runMailboxSync()
                      else loadMessages()
                    }}
                  >
                    {t('common.retry')}
                  </button>
                </div>
              )}
              {!listFailed && listWaiting && (
                <MailListPlaceholder
                  label={t(visibleMessages === null ? 'inbox.readingCache' : 'mailSync.first')}
                  visible={showListPlaceholder}
                />
              )}
              {!listFailed && !listWaiting && visibleMessages?.length === 0 && (
                <div className="px-2 py-6 text-sm text-muted-foreground">
                  {mailboxPath ? (
                    t('inbox.emptyMailbox')
                  ) : firstFetchFailed ? (
                    t('mailSync.unknown')
                  ) : mailboxState === 'no-accounts' && plainFolder ? (
                    <Link to="/settings/accounts" className="mail-list-accent-text">
                      {t('accounts.emptyBody')}
                    </Link>
                  ) : unreadOnly ? (
                    t('inbox.emptyUnread')
                  ) : categoryId ? (
                    t('inbox.emptyCategory')
                  ) : otherScoped ? (
                    t('inbox.emptyOther')
                  ) : importantScoped ? (
                    t('inbox.emptyImportant')
                  ) : needsReplyScoped ? (
                    t('inbox.emptyNeedsReply')
                  ) : verificationScoped ? (
                    t('inbox.emptyVerification')
                  ) : mailScoped && mailView === 'unread' ? (
                    t('inbox.emptyUnread')
                  ) : mailScoped && mailView === 'flagged' ? (
                    t('inbox.emptyFlagged')
                  ) : mailScoped && mailView === 'drafts' ? (
                    t('inbox.emptyDrafts')
                  ) : mailScoped && mailView === 'sent' ? (
                    t('inbox.emptySent')
                  ) : (
                    t('inbox.emptyInbox')
                  )}
                </div>
              )}
              <div
                ref={rootListboxRef}
                className="mail-list-box"
                tabIndex={0}
                role="listbox"
                aria-label={t('inbox.messagesAria')}
                aria-activedescendant={rootActiveMessageId}
                aria-busy={listWaiting && !listFailed}
                onKeyDown={handleListKeyDown}
              >
                {visibleMessages && visibleMessages.length > 0 && (
                  <ul className="mail-list-items">
                    {senderItemSequence.map((item) => {
                      if (item.kind === 'group') return renderSenderGroupRow(item.group)
                      if (item.kind === 'disabled-group')
                        return renderDisabledGroupHeader(item.group)
                      return renderMessageRow(item.message)
                    })}
                  </ul>
                )}
              </div>
            </div>
          </section>
          <section className="mail-list-pane mail-list-sender" inert={!senderView}>
            {senderPaneAddress !== null && (
              <>
                <header className="drag shrink-0 px-3.5 pt-2.5 pb-3">
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <button
                      ref={backButtonRef}
                      type="button"
                      onClick={handleReturnToRoot}
                      className="mail-list-action mail-list-accent-text no-drag flex min-h-7 w-fit shrink-0 items-center gap-1 rounded-lg pr-1.5 pl-0.5 text-xs font-semibold"
                    >
                      <ChevronLeftIcon aria-hidden="true" className="size-3.5" />
                      {t('inbox.senderGroupingBack')}
                    </button>
                    {senderView && !mailboxPath && (
                      <MailSyncControl
                        accountId={accountId}
                        folder={syncFolder}
                        hasAccounts={hasAccounts}
                        newMessageCount={senderNewCount}
                        onShowNew={() => showNewMail(true)}
                      />
                    )}
                  </div>
                  <div className="mt-2 flex min-w-0 items-center gap-2">
                    <SenderAvatar name={senderDisplayName} address={senderPaneAddress} />
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-sm font-semibold" title={senderDisplayName}>
                        {senderDisplayName}
                      </h2>
                      <p
                        className="truncate text-[11px] text-muted-foreground"
                        title={senderPaneAddress}
                      >
                        {t('inbox.senderGroupingMessageCount', { count: drilldownMessages.length })}
                        {senderUnreadCount > 0 &&
                          ` · ${t('inbox.senderGroupingUnreadCount', { count: senderUnreadCount })}`}
                        {` · ${senderPaneAddress}`}
                      </p>
                    </div>
                    <GroupingSwitch
                      checked={!disabledSenderSet.has(senderPaneAddress)}
                      label={t('inbox.senderGroupingShort')}
                      ariaLabel={t('inbox.senderGroupingToggle', { email: senderPaneAddress })}
                      saving={savingGrouping}
                      onToggle={() => {
                        handleSetSenderDisabled(senderPaneAddress, true)
                        handleReturnToRoot()
                      }}
                    />
                  </div>
                </header>
                <div
                  ref={senderListRef}
                  className="mail-list-scroll"
                  tabIndex={0}
                  role="listbox"
                  aria-label={t('inbox.senderGroupingAllMessages')}
                  aria-activedescendant={senderActiveMessageId}
                  onKeyDown={handleListKeyDown}
                  onScroll={(event) => {
                    if (senderNewCount > 0 && event.currentTarget.scrollTop <= NEAR_LIST_TOP) {
                      setSenderNew(new Set())
                    }
                  }}
                >
                  <ul className="mail-list-items">
                    {drilldownMessages.map((message) => renderMessageRow(message, true))}
                  </ul>
                </div>
              </>
            )}
          </section>
        </div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="reader" defaultSize="65%" minSize="35%">
        <div className="bg-surface h-full">
          <MessageReader
            key={selected ? rowKey(selected) : 'unselected'}
            selected={selected}
            preview={selectedPreview}
            accounts={accounts}
            onMessageAction={handleMessageAction}
            senderGroupName={senderView ? senderDisplayName : null}
            senderView={senderView}
            senderPosition={
              senderView && senderSelectedIndex >= 0
                ? { index: senderSelectedIndex + 1, total: drilldownMessages.length }
                : null
            }
          />
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}

function GroupingSwitch({
  checked,
  label,
  ariaLabel,
  saving,
  onToggle
}: {
  checked: boolean
  label: string
  ariaLabel?: string
  saving: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-disabled={saving}
      onClick={() => {
        if (!saving) onToggle()
      }}
      className="mail-grouping-switch mail-list-action no-drag flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg px-1 text-xs font-medium whitespace-nowrap"
    >
      {label}
      <span aria-hidden="true" className="mail-grouping-track" />
    </button>
  )
}

function SenderAvatar({
  name,
  address,
  unread
}: {
  name: string
  address: string
  unread?: boolean
}): React.JSX.Element {
  const tint = senderAvatarColor(address)
  return (
    <span
      aria-hidden="true"
      className="relative grid size-8 shrink-0 place-items-center rounded-[10px] text-xs font-semibold"
      style={{
        backgroundColor: `color-mix(in oklab, ${tint} 24%, var(--mail-card))`,
        color: `color-mix(in oklab, ${tint} 55%, var(--foreground))`
      }}
    >
      {senderInitials(name, address)}
      {unread && <span className="mail-unread-dot mail-avatar-dot" />}
    </span>
  )
}

function MessageMeta({
  message,
  aiReady,
  category,
  allowUncategorized,
  account
}: {
  message: Message
  aiReady: boolean
  category: Category | null
  allowUncategorized: boolean
  account: Account | null
}): React.JSX.Element | null {
  const t = useT()
  const isAnalyzing = aiReady && message.folder === 'inbox' && message.categorizedAt === null
  const CategoryIcon = category ? categoryIconComponent(category.icon) : null
  const categoryLabel =
    message.folder !== 'inbox'
      ? null
      : isAnalyzing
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
  onToggleFlagged,
  readOnly,
  aiReady,
  draftFeatureOn,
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
  threadFeatureOn,
  senderGroupName,
  senderView,
  senderPosition
}: {
  t: TFunction
  message: MessageWithBody
  onToggleSeen: () => void
  onToggleFlagged: () => void
  readOnly: boolean
  aiReady: boolean
  draftFeatureOn: boolean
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
  senderGroupName: string | null
  senderView: boolean
  senderPosition: { index: number; total: number } | null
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
      {(senderGroupName || senderPosition) && (
        <span className="mr-2 flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
          <span className="shrink-0">{t('inbox.senderGrouping')}</span>
          {senderGroupName && (
            <>
              <span className="text-border" aria-hidden="true">
                ·
              </span>
              <span className="max-w-32 truncate text-foreground">{senderGroupName}</span>
            </>
          )}
          {senderView && senderPosition && (
            <span className="shrink-0 tabular-nums">
              {senderPosition.index}/{senderPosition.total}
            </span>
          )}
        </span>
      )}
      <ToolbarButton
        label={message.seen ? t('inbox.markAsUnread') : t('inbox.markAsRead')}
        onClick={onToggleSeen}
      >
        {message.seen ? <MailIcon className="size-4" /> : <MailOpenIcon className="size-4" />}
      </ToolbarButton>
      {!readOnly && (
        <>
          <ToolbarButton
            label={message.flagged ? t('inbox.unflag') : t('inbox.flag')}
            onClick={onToggleFlagged}
            pressed={message.flagged}
          >
            <FlagIcon className="size-4" />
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
        </>
      )}
      <ToolbarButton label={t('inbox.reply')} onClick={onReply}>
        <CornerUpLeftIcon className="size-4" />
      </ToolbarButton>
      <ToolbarButton label={t('inbox.replyAll')} hotkey="R" onClick={onReplyAll}>
        <ReplyAllIcon className="size-4" />
      </ToolbarButton>
      <ToolbarButton label={t('inbox.forward')} hotkey="F" onClick={onForward}>
        <CornerUpRightIcon className="size-4" />
      </ToolbarButton>
      {draftFeatureOn && (
        <ToolbarButton label={t('inbox.replyAllWithAi')} hotkey="I" onClick={onReplyAllWithAi}>
          <SparklesIcon className="size-4" />
        </ToolbarButton>
      )}
      {!readOnly && (
        <>
          <span className="mx-1 h-5 w-px bg-border" />
          <ToolbarButton
            label={
              message.isVerification
                ? t('inbox.verification')
                : message.aiPriority === 'high'
                  ? t('inbox.unmarkImportant')
                  : t('inbox.markImportant')
            }
            onClick={onToggleImportant}
            pressed={message.aiPriority === 'high'}
            disabled={message.isVerification}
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
          {aiReady && (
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
          )}
          {aiReady && threadFeatureOn && (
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
        </>
      )}
    </div>
  )
}

function ReaderLoadingState({ label }: { label: string }): React.JSX.Element {
  return (
    <div
      className="mail-reader-body-state flex min-h-0 flex-1 flex-col"
      role="status"
      aria-live="polite"
    >
      <div className="mail-reader-loading-label">
        <Loader2Icon aria-hidden="true" className="size-4 motion-safe:animate-spin" />
        <span>{label}</span>
      </div>
      <div aria-hidden="true" className="mail-reader-skeleton">
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>
    </div>
  )
}

function ReaderFailureState({
  title,
  reason,
  retryLabel,
  onRetry
}: {
  title: string
  reason: string
  retryLabel: string
  onRetry: () => void
}): React.JSX.Element {
  return (
    <div
      className="mail-reader-body-state mail-reader-error flex min-h-0 flex-1 items-center justify-center"
      role="alert"
    >
      <div className="flex min-w-0 max-w-md items-start gap-3">
        <AlertCircleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-destructive" />
        <div className="min-w-0">
          <p className="mail-reader-error-title">{title}</p>
          <p className="mail-reader-error-reason">{reason}</p>
          <button type="button" className="mail-reader-retry" onClick={onRetry}>
            {retryLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function MessageReader({
  selected,
  preview,
  accounts,
  onMessageAction,
  senderGroupName,
  senderView,
  senderPosition,
  boardItem,
  readOnlyPreview = false
}: {
  selected: MessageSelection | null
  preview: Message | undefined
  accounts: Account[]
  onMessageAction?: (
    action: MessageAction,
    message: Pick<
      MessageWithBody,
      'accountId' | 'folder' | 'uid' | 'subject' | 'archivedAt' | 'completedAt'
    >
  ) => void
  senderGroupName: string | null
  senderView: boolean
  senderPosition: { index: number; total: number } | null
  boardItem?: SmartBoardItem
  readOnlyPreview?: boolean
}): React.JSX.Element {
  const { t, language: locale, errorMessage } = useI18n()
  const selectedKey = selected
    ? `${selected.accountId}:${selected.folder}:${selected.uidValidity ?? ''}:${selected.uid}`
    : ''
  const [storedMessage, setMessage] = useState<MessageWithBody | null>(null)
  const previousPreview = useRef(preview)
  useEffect(() => {
    const previous = previousPreview.current
    previousPreview.current = preview
    if (!preview || !previous || messageKey(previous) !== messageKey(preview)) return
    // Refresh metadata in place without replacing body/attachment references or
    // reopening the iframe when the list is invalidated by new mail.
    const fields = [
      'seen',
      'flagged',
      'aiSummary',
      'aiPriority',
      'aiNeedsReply',
      'categoryId',
      'categorizedAt',
      'archivedAt',
      'completedAt',
      'isVerification',
      'verificationCode'
    ] as const
    const changes = Object.fromEntries(
      fields
        .filter((field) => previous[field] !== preview[field])
        .map((field) => [field, preview[field]])
    )
    if (Object.keys(changes).length === 0) return
    setMessage((current) =>
      current && messageKey(current) === messageKey(preview) ? { ...current, ...changes } : current
    )
  }, [preview])
  const [requestState, setRequestState] = useState<ReaderRequestState>({
    key: '',
    status: 'loading'
  })
  const activeRequest: ReaderRequestState =
    selected && requestState.key === selectedKey
      ? requestState
      : { key: selectedKey, status: 'loading' }
  const message = activeRequest.status === 'ready' ? storedMessage : null
  const loadState = activeRequest.status
  const [attempt, setAttempt] = useState(0)
  const [loadRemoteImages, setLoadRemoteImages] = useState(false)
  const [categories, setCategories] = useState<Category[]>([])
  const [allowUncategorized, setAllowUncategorized] = useState(true)
  const [aiReady, setAiReady] = useState(false)
  const [draftFeatureOn, setDraftFeatureOn] = useState(false)
  const [compose, setCompose] = useState<{
    mode: ComposeMode
    aiPromptOpen?: boolean
  } | null>(null)
  const [reanalyzing, setReanalyzing] = useState(false)
  const [threadSummary, setThreadSummaryState] = useState<AiThreadSummary | null>(null)
  const [summarizingThread, setSummarizingThread] = useState(false)
  const [threadFeatureOn, setThreadFeatureOn] = useState(false)
  const originalBodyRef = useRef<HTMLDivElement>(null)
  const retryReader = useCallback((): void => {
    if (!selectedKey) return
    setMessage(null)
    setRequestState({ key: selectedKey, status: 'loading' })
    setAttempt((value) => value + 1)
  }, [selectedKey])

  useEffect(() => {
    let cancelled = false
    window.api.settings.get().then((s) => {
      if (!cancelled) setThreadFeatureOn(isAiUsable(s) && s.aiFeatures.threadSummary)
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
      const usable = isAiUsable(s)
      setAiReady(usable && s.aiFeatures.categorize)
      setDraftFeatureOn(usable && s.aiFeatures.draftReplies)
      setThreadFeatureOn(usable && s.aiFeatures.threadSummary)
    })
    return () => {
      cancelled = true
    }
  }, [selected])

  useEffect(() => {
    void attempt
    if (!selected) {
      setMessage(null)
      setRequestState({ key: '', status: 'loading' })
      return
    }
    const requestKey = selectedKey
    let cancelled = false
    setMessage(null)
    setRequestState({ key: requestKey, status: 'loading' })
    window.api.messages
      .get(selected.accountId, selected.uid, selected.folder)
      .then((m) => {
        if (cancelled) return
        if (m && selected.uidValidity !== undefined && m.uidValidity !== selected.uidValidity) {
          setMessage(null)
          setRequestState({ key: requestKey, status: 'missing' })
          return
        }
        if (!m) {
          setMessage(null)
          setRequestState({ key: requestKey, status: 'missing' })
          return
        }
        setMessage(m)
        setRequestState({ key: requestKey, status: 'ready' })
        if (!m.seen && !readOnlyPreview) {
          setMessage({ ...m, seen: true })
          window.api.messages.setSeen(m.accountId, m.uid, true, m.folder, true).catch((err) => {
            if (cancelled) return
            setMessage((current) => current && { ...current, seen: false })
            notify.failed(errorMessage(err))
          })
        }
      })
      .catch((error) => {
        if (cancelled) return
        setMessage(null)
        setRequestState({ key: requestKey, status: 'failed', error })
      })
    return () => {
      cancelled = true
    }
  }, [selected, selectedKey, attempt, errorMessage, readOnlyPreview])

  const handlePrimaryAction = useCallback((): void => {
    if (!message || message.folder !== 'inbox') return
    onMessageAction?.(primaryActionForMessage(message), message)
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
        if (!draftFeatureOn) return
        setCompose({ mode: 'replyAll', aiPromptOpen: true })
        return
      }
      if (!message) return
      if (shortcut === 'primaryAction') {
        if (message.folder !== 'inbox') return
        onMessageAction?.(primaryActionForMessage(message), message)
        return
      }
      onMessageAction?.(shortcut, message)
    },
    [message, onMessageAction, draftFeatureOn]
  )

  // R → Reply All, F → Forward, while a message is open and focus isn't in
  // an editable field (the message list listbox counts as non-editable).
  useEffect(() => {
    if (!message || compose || readOnlyPreview) return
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
        if (!draftFeatureOn) return
        event.preventDefault()
        runReaderShortcut('replyAllWithAi')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [message, compose, runReaderShortcut, draftFeatureOn, readOnlyPreview])

  if (!selected) {
    return (
      <div className="bg-surface flex h-full items-center justify-center text-sm text-muted-foreground">
        {t('inbox.selectMessage')}
      </div>
    )
  }

  if (!message) {
    const failureTitle = t(
      loadState === 'missing' ? 'inbox.messageUnavailable' : 'inbox.readerLoadFailed'
    )
    const reportedReason =
      activeRequest.status === 'failed' ? errorMessage(activeRequest.error).trim() : ''
    const failureReason =
      loadState === 'missing'
        ? t('inbox.readerMissingReason')
        : reportedReason && reportedReason !== failureTitle
          ? reportedReason
          : t('inbox.readerFailureUnknown')
    return (
      <article className="flex h-full flex-col" aria-busy={loadState === 'loading'}>
        <div aria-hidden="true" className="mail-reader-placeholder-toolbar" />
        {preview && (
          <header className="shrink-0 border-b px-6 pt-5 pb-4">
            <h1 className="text-xl font-semibold">{preview.subject || t('inbox.noSubject')}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{senderLabel(t, preview)}</p>
          </header>
        )}
        {loadState === 'loading' ? (
          <ReaderLoadingState label={t('inbox.readerLoading')} />
        ) : (
          <ReaderFailureState
            title={failureTitle}
            reason={failureReason}
            retryLabel={t('common.retry')}
            onRetry={retryReader}
          />
        )}
      </article>
    )
  }

  async function handleToggleSeen(): Promise<void> {
    if (!message) return
    const next = !message.seen
    setMessage({ ...message, seen: next })
    try {
      await window.api.messages.setSeen(message.accountId, message.uid, next, message.folder)
    } catch (err) {
      notify.failed(errorMessage(err))
      setMessage((prev) => (prev ? { ...prev, seen: !next } : prev))
    }
  }

  async function handleToggleFlagged(): Promise<void> {
    if (!message || message.folder !== 'inbox') return
    const next = !message.flagged
    setMessage({ ...message, flagged: next })
    try {
      await window.api.messages.setFlagged(message.accountId, message.uid, next)
    } catch (err) {
      notify.failed(errorMessage(err))
      setMessage((prev) => (prev ? { ...prev, flagged: message.flagged } : prev))
    }
  }

  async function handleSetCategory(categoryId: string | null): Promise<void> {
    if (!message) return
    if (message.categorizedAt !== null && message.categoryId === categoryId) return
    const previous = { categoryId: message.categoryId, categorizedAt: message.categorizedAt }
    setMessage({
      ...message,
      categoryId,
      categorizedAt: Date.now()
    })
    try {
      await window.api.messages.setCategory(message.accountId, message.uid, categoryId)
    } catch (err) {
      notify.failed(errorMessage(err))
      setMessage((prev) => (prev ? { ...prev, ...previous } : prev))
    }
  }

  /** Re-run the AI verdict for just this message. */
  async function handleReanalyze(): Promise<void> {
    if (!message || reanalyzing) return
    setReanalyzing(true)
    try {
      await window.api.ai.reanalyze({ accountId: message.accountId, uid: message.uid })
      const fresh = await window.api.messages.get(message.accountId, message.uid, message.folder)
      if (fresh) setMessage(fresh)
    } catch (err) {
      notify.failed(errorMessage(err))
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
      notify.failed(errorMessage(err))
      setMessage((prev) => (prev ? { ...prev, aiNeedsReply: message.aiNeedsReply } : prev))
    }
  }

  async function handleToggleImportant(): Promise<void> {
    if (!message || message.isVerification) return
    const next = message.aiPriority === 'high' ? null : 'high'
    setMessage({ ...message, aiPriority: next })
    try {
      await window.api.messages.setPriority(message.accountId, message.uid, next)
    } catch (err) {
      notify.failed(errorMessage(err))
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
      notify.failed(errorMessage(err))
    } finally {
      setSummarizingThread(false)
    }
  }

  return (
    <article className="flex h-full flex-col">
      {readOnlyPreview ? (
        <div className="drag flex min-h-11 shrink-0 items-center border-b px-4 text-xs text-muted-foreground select-none">
          {t('boards.readOnlyPreview')}
        </div>
      ) : (
        <MessageToolbar
          t={t}
          message={message}
          onToggleSeen={handleToggleSeen}
          onToggleFlagged={handleToggleFlagged}
          readOnly={message.folder !== 'inbox'}
          aiReady={aiReady}
          draftFeatureOn={draftFeatureOn}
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
          senderGroupName={senderGroupName}
          senderView={senderView}
          senderPosition={senderPosition}
        />
      )}
      <header className="shrink-0 border-b px-6 pt-5 pb-4">
        {((message.aiPriority === 'high' && !message.isVerification) || message.aiNeedsReply) && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            {message.aiPriority === 'high' && !message.isVerification && (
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
          <span className="ml-3">{new Date(message.date).toLocaleString(locale)}</span>
        </div>
        {message.to.length > 0 && (
          <div className="mt-1 text-xs text-muted-foreground">
            {t('inbox.toLabel')}{' '}
            {message.to.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ')}
          </div>
        )}
        {boardItem?.verification && (
          <div className="mt-3 space-y-1">
            {boardItem.verification.platform && (
              <p className="text-sm font-medium">{boardItem.verification.platform}</p>
            )}
            <SmartBoardCode item={boardItem} disabled={readOnlyPreview} />
          </div>
        )}
        {(boardItem?.deadline || boardItem?.evidence) && (
          <div className="mt-3 space-y-1 rounded-lg bg-muted/70 px-3 py-2 text-xs">
            {boardItem.deadline && (
              <p className="font-medium">
                {t('boards.deadline', { time: boardDeadline(locale, boardItem.deadline) })}
              </p>
            )}
            {boardItem.evidence && (
              <>
                <p className="text-muted-foreground">{t('boards.evidence')}</p>
                <blockquote className="line-clamp-2 border-l-2 border-primary/50 pl-2">
                  {boardItem.evidence}
                </blockquote>
                <button
                  type="button"
                  className="no-drag rounded-sm text-primary hover:underline"
                  onClick={() => {
                    originalBodyRef.current?.scrollIntoView({ block: 'nearest' })
                    originalBodyRef.current?.focus()
                  }}
                >
                  {t('boards.openOriginal')}
                </button>
              </>
            )}
          </div>
        )}
      </header>
      {message.bodyHtml ? (
        // Iframe scrolls its own content — give it the full remaining space.
        <div ref={originalBodyRef} tabIndex={-1} className="min-h-0 flex-1">
          <SandboxedHtmlFrame
            iframeTitle={t('inbox.emailBodyTitle')}
            html={message.bodyHtml}
            attachments={message.inlineAttachments}
            loadRemoteImages={!readOnlyPreview && loadRemoteImages}
            onShortcut={compose || readOnlyPreview ? null : runReaderShortcut}
          />
        </div>
      ) : message.bodyText ? (
        <div
          ref={originalBodyRef}
          tabIndex={-1}
          className="mail-reader-body-ready flex-1 overflow-auto p-6"
        >
          <pre className="font-sans text-sm whitespace-pre-wrap">{message.bodyText}</pre>
        </div>
      ) : (
        <div className="mail-reader-body-ready flex-1 p-6">
          <p className="text-sm text-muted-foreground">{t('inbox.emptyBody')}</p>
        </div>
      )}
      {!readOnlyPreview && (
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
      )}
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
  const { t, errorMessage } = useI18n()
  const { resolved: theme } = useTheme()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [renderAttempt, setRenderAttempt] = useState(0)
  const [loadedSrcDoc, setLoadedSrcDoc] = useState<string | null>(null)
  const [frameFailed, setFrameFailed] = useState(false)
  const prepared = useMemo(() => {
    void renderAttempt
    try {
      return {
        srcDoc: buildSanitizedEmailDocument(html, attachments, { loadRemoteImages, theme }),
        error: null
      }
    } catch (error) {
      return { srcDoc: null, error }
    }
  }, [html, attachments, loadRemoteImages, theme, renderAttempt])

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

  if (prepared.srcDoc === null || frameFailed) {
    const failureTitle = t('inbox.readerLoadFailed')
    const reportedReason = prepared.error === null ? '' : errorMessage(prepared.error).trim()
    const failureReason =
      !frameFailed && reportedReason && reportedReason !== failureTitle
        ? reportedReason
        : t('inbox.readerFrameFailed')
    return (
      <ReaderFailureState
        title={failureTitle}
        reason={failureReason}
        retryLabel={t('common.retry')}
        onRetry={() => {
          setFrameFailed(false)
          setLoadedSrcDoc(null)
          setRenderAttempt((value) => value + 1)
        }}
      />
    )
  }

  const srcDoc = prepared.srcDoc
  const frameReady = loadedSrcDoc === srcDoc

  return (
    <div className="relative h-full w-full">
      {!frameReady && (
        <div className="absolute inset-0">
          <ReaderLoadingState label={t('inbox.readerLoading')} />
        </div>
      )}
      <iframe
        ref={frameRef}
        title={iframeTitle}
        // Scripts run in an opaque origin with a CSP nonce that only whitelists
        // our shortcut bridge. Popups still route externally via main.
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
        srcDoc={srcDoc}
        onLoad={() => setLoadedSrcDoc(srcDoc)}
        onError={() => {
          setLoadedSrcDoc(null)
          setFrameFailed(true)
        }}
        className={cn(
          'block h-full w-full border-0 bg-transparent motion-safe:transition-opacity motion-safe:duration-150',
          frameReady ? 'opacity-100' : 'pointer-events-none opacity-0'
        )}
        style={{ colorScheme: theme }}
      />
    </div>
  )
}
