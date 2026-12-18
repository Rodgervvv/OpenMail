import { isMailSyncActive, summarizeMailSync } from '@shared/mail-sync-summary'
import type {
  MailFetchRequest,
  MailFolderSyncStatus,
  MailSyncFailure,
  MessageFolder
} from '@shared/settings'
import {
  AlertCircleIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  Loader2Icon,
  RefreshCwIcon
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useDelayedPending } from '@/hooks/use-delayed-pending'
import { type TFunction, useI18n } from '@/lib/i18n'
import { useMailSync } from '@/lib/mail-sync'
import { notify } from '@/lib/notifications'

function requiresSettings(failure: MailSyncFailure | null): boolean {
  return failure === 'credentials' || failure === 'server'
}

function accountResult(t: TFunction, status: MailFolderSyncStatus): string {
  if (isMailSyncActive(status))
    return t(status.retrying ? 'mailSync.retrying' : 'mailSync.receiving')
  if (status.phase === 'failed' && status.failure) {
    const reason = t(`mailSync.${status.failure}`)
    return status.received > 0
      ? `${t('mailSync.received', { count: status.received })} · ${reason}`
      : reason
  }
  if (status.phase === 'unavailable') return t('mailSync.unavailable')
  if (status.received > 0) return t('mailSync.received', { count: status.received })
  if (status.phase === 'idle') {
    return t(status.lastSuccessfulAt === null ? 'mailSync.pending' : 'mailSync.notChecked')
  }
  return t('mailSync.zero')
}

const RESULT_DURATION_MS = 2400

export function MailSyncControl({
  accountId,
  folder,
  hasAccounts,
  newMessageCount = 0,
  onShowNew,
  dense = false,
  issuesOnly = false
}: {
  accountId?: string
  folder: MessageFolder
  hasAccounts: boolean
  newMessageCount?: number
  onShowNew?: () => void
  dense?: boolean
  issuesOnly?: boolean
}): React.JSX.Element | null {
  const { t, language } = useI18n()
  const snapshot = useMailSync()
  const formatter = useMemo(
    () => new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short' }),
    [language]
  )
  const { entries, failed, issue, busy, checked, received, finishedAt, wasManual } = useMemo(
    () => summarizeMailSync(snapshot?.accounts ?? [], folder, accountId),
    [snapshot, accountId, folder]
  )
  const [open, setOpen] = useState(false)
  const [requesting, setRequesting] = useState<ReadonlySet<string | null>>(() => new Set())
  const requestRef = useRef(new Set<string | null>())
  const [expiredAt, setExpiredAt] = useState(0)
  const showBusy = useDelayedPending(busy)
  const isRequested = (id: string): boolean => requesting.has(null) || requesting.has(id)
  const retryable = failed.filter(
    ({ account, status }) => !requiresSettings(status.failure) && !isRequested(account.accountId)
  )
  const stillFresh = finishedAt > expiredAt && Date.now() - finishedAt < RESULT_DURATION_MS
  useEffect(() => {
    if (finishedAt === 0) return
    const timer = window.setTimeout(
      () => setExpiredAt(finishedAt),
      Math.max(0, finishedAt + RESULT_DURATION_MS - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [finishedAt])

  async function fetch(request: MailFetchRequest = {}): Promise<void> {
    const calls = requestRef.current
    if (calls.has(null) || (!request.accountIds && calls.size > 0)) return
    const accountIds = request.accountIds?.filter((id) => !calls.has(id))
    if (accountIds?.length === 0) return
    const keys = accountIds ?? [null]
    for (const key of keys) calls.add(key)
    setRequesting(new Set(calls))
    try {
      await window.api.sync.fetchAll({ ...request, accountIds })
    } catch {
      notify.failed(t('mailSync.unknown'))
    } finally {
      for (const key of keys) calls.delete(key)
      setRequesting(new Set(calls))
    }
  }

  const receivedLabel = received > 0 ? t('mailSync.received', { count: received }) : ''
  const detailPrefix =
    receivedLabel || (checked > 0 ? t('mailSync.checked', { count: checked }) : '')
  const issueLabel =
    issue === 'offline'
      ? t('mailSync.offline')
      : issue === 'all'
        ? t('mailSync.allFailed', { count: failed.length })
        : issue === 'partial'
          ? t('mailSync.issues', { count: failed.length })
          : ''
  const compactIssue = Boolean(issueLabel) && (dense || newMessageCount > 0 || language === 'en')
  const compactIssueLabel =
    issue === 'offline'
      ? t('mailSync.offlineShort')
      : t('mailSync.issuesShort', { count: failed.length })
  const compactNew = newMessageCount > 0 && Boolean(issueLabel)
  const checkedLabel = checked > 0 ? t('mailSync.upToDate') : t('mailSync.unavailable')
  const progressLabel =
    receivedLabel && !dense && newMessageCount === 0
      ? `${receivedLabel} · ${t('mailSync.receiving')}`
      : t('mailSync.receiving')
  const feedback = issueLabel
    ? [detailPrefix, issueLabel, showBusy ? t('mailSync.receiving') : '']
        .filter(Boolean)
        .join(' · ')
    : showBusy
      ? progressLabel
      : stillFresh && (received > 0 || wasManual)
        ? receivedLabel || checkedLabel
        : ''
  const showDetails = Boolean(issueLabel) || open
  if (issuesOnly && !showDetails) return null

  return (
    <div className="mail-sync-control no-drag">
      {!issuesOnly && (
        <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {feedback}
        </span>
      )}
      {newMessageCount > 0 && (
        <button
          type="button"
          onClick={onShowNew}
          className="mail-list-action mail-sync-new mail-list-accent-text"
          title={t('inbox.newMailAbove', { count: newMessageCount })}
          aria-label={t('inbox.newMailAbove', { count: newMessageCount })}
        >
          <ArrowUpIcon aria-hidden="true" className="size-3 shrink-0" />
          <span className="truncate">
            {compactNew ? newMessageCount : t('inbox.newMailAbove', { count: newMessageCount })}
          </span>
        </button>
      )}
      {showDetails ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="mail-list-action mail-sync-details-trigger"
              aria-label={feedback || t('mailSync.details')}
              title={feedback || t('mailSync.details')}
            >
              {showBusy && (
                <Loader2Icon
                  aria-hidden="true"
                  className="size-3 shrink-0 motion-safe:animate-spin"
                />
              )}
              {compactIssue ? (
                <>
                  {!showBusy && <AlertCircleIcon aria-hidden="true" className="size-3 shrink-0" />}
                  <span className="truncate">{compactIssueLabel}</span>
                </>
              ) : (
                <>
                  {detailPrefix && issueLabel && (
                    <span data-sync-total className="truncate">
                      {detailPrefix} ·
                    </span>
                  )}
                  <span className="truncate" data-issue={Boolean(issueLabel)}>
                    {issueLabel || feedback || t('mailSync.details')}
                  </span>
                </>
              )}
              <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0" />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            aria-label={t('mailSync.details')}
            className="mail-sync-popover max-h-(--radix-popover-content-available-height) w-[min(20rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border-0 px-3 py-2.5"
          >
            <h3 className="px-1 pb-1.5 text-sm font-semibold">{t('mailSync.details')}</h3>
            <ul aria-label={t('mailSync.details')} className="space-y-1">
              {entries.map(({ account, status }) => {
                const label = account.label?.trim() || account.email
                const checking = isMailSyncActive(status)
                const needsAction = status.phase === 'failed'
                const inspect = requiresSettings(status.failure)
                const pending = checking || isRequested(account.accountId)
                return (
                  <li
                    key={account.accountId}
                    className="mail-sync-account"
                    data-sync-account={account.accountId}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium" title={account.email}>
                        {label}
                      </p>
                      <p className="mail-sync-account-status" data-issue={needsAction}>
                        {accountResult(t, status)}
                      </p>
                      {needsAction && status.lastSuccessfulAt !== null && (
                        <p className="text-[11px] text-muted-foreground">
                          {t('mailSync.lastSuccessful', {
                            time: formatter.format(status.lastSuccessfulAt)
                          })}
                        </p>
                      )}
                    </div>
                    {needsAction && inspect ? (
                      <Link
                        className="mail-list-action mail-sync-account-action"
                        to={`/settings/accounts?inspect=${encodeURIComponent(account.accountId)}&reason=${status.failure}`}
                        aria-label={t('mailSync.checkAccountAria', { account: label })}
                      >
                        {t('mailSync.checkAccount')}
                      </Link>
                    ) : needsAction || (checking && status.retrying) ? (
                      <button
                        className="mail-list-action mail-sync-account-action"
                        type="button"
                        aria-label={t('mailSync.retryAccount', { account: label })}
                        aria-disabled={pending}
                        onClick={() => {
                          if (!pending) void fetch({ accountIds: [account.accountId], retry: true })
                        }}
                      >
                        {pending ? t('mailSync.retrying') : t('common.retry')}
                      </button>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {retryable.length > 1 && (
              <button
                className="mail-list-action mail-sync-account-action mt-1 px-1"
                type="button"
                onClick={() =>
                  void fetch({
                    accountIds: retryable.map(({ account }) => account.accountId),
                    retry: true
                  })
                }
              >
                {t('mailSync.retryFailed')}
              </button>
            )}
          </PopoverContent>
        </Popover>
      ) : feedback ? (
        <span className="mail-sync-feedback" aria-hidden="true" title={feedback}>
          {showBusy && <Loader2Icon className="size-3 shrink-0 motion-safe:animate-spin" />}
          <span className="truncate">{feedback}</span>
        </span>
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => void fetch({ accountIds: accountId ? [accountId] : undefined })}
              disabled={!hasAccounts || busy || requesting.size > 0}
              className="mail-list-action shrink-0 rounded p-1 text-muted-foreground disabled:opacity-50"
              aria-label={t('inbox.refresh')}
            >
              <RefreshCwIcon className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>{t('inbox.syncNow')}</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
