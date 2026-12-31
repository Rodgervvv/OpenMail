import { type Account, FETCH_WINDOWS, IMAP_PROVIDERS } from '@shared/settings'
import {
  GripVerticalIcon,
  Loader2Icon,
  MailIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { AddAccountDialog } from '@/components/add-account-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAccountSetup } from '@/hooks/use-account-setup'
import { type TFunction, useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'
import { cn } from '@/lib/utils'

type AccountDragMode = 'pointer' | 'keyboard'

type AccountDragState = {
  accountId: string
  email: string
  mode: AccountDragMode
  pointerId?: number
  originalIndex: number
  targetIndex: number
  dropBoundary: number
  grabOffsetY?: number
  grabOffsetX?: number
  ghostLeft?: number
  ghostTop?: number
  ghostWidth?: number
}

const DRAG_THRESHOLD_PX = 4
const PREVIEW_OFFSET_X = 22
const PREVIEW_MAX_WIDTH = 320
const AUTO_SCROLL_EDGE_PX = 56
const AUTO_SCROLL_MAX_PX = 14

function previewLeftFor(pointerX: number, grabOffsetX: number, width: number): number {
  const raw = pointerX - grabOffsetX + PREVIEW_OFFSET_X
  return Math.max(12, Math.min(window.innerWidth - width - 12, raw))
}

function accountRowElements(list: HTMLUListElement | null): HTMLElement[] {
  return list ? Array.from(list.querySelectorAll<HTMLElement>('[data-account-id]')) : []
}

function dropBoundaryAt(list: HTMLUListElement | null, pointerY: number): number {
  const rows = accountRowElements(list)
  for (let index = 0; index < rows.length; index += 1) {
    const rect = rows[index].getBoundingClientRect()
    if (pointerY < rect.top + rect.height / 2) return index
  }
  return rows.length
}

function targetIndexForBoundary(boundary: number, originalIndex: number): number {
  return boundary > originalIndex ? boundary - 1 : boundary
}

function boundaryForTargetIndex(targetIndex: number, originalIndex: number): number {
  return targetIndex > originalIndex ? targetIndex + 1 : targetIndex
}

function scrollContainerFor(element: HTMLElement | null): HTMLElement | null {
  let current = element?.parentElement ?? null
  while (current) {
    const overflowY = window.getComputedStyle(current).overflowY
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      current.scrollHeight > current.clientHeight
    ) {
      return current
    }
    current = current.parentElement
  }
  return null
}

function providerLabel(t: TFunction, value: Account['provider']): string {
  const entry = IMAP_PROVIDERS.find((p) => p.value === value)
  return entry ? t(entry.labelKey) : value
}

function AccountRow({
  account,
  onChange,
  onRemove,
  onDragPointerDown,
  onDragPointerMove,
  onDragPointerUp,
  onDragPointerCancel,
  onDragLostPointerCapture,
  onDragKeyDown,
  removing,
  locked,
  dragMode,
  sortable,
  dropBefore,
  dropAfter
}: {
  account: Account
  onChange: (next: Account) => void
  onRemove: () => void
  onDragPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void
  onDragPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => void
  onDragPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => void
  onDragPointerCancel: (event: React.PointerEvent<HTMLButtonElement>) => void
  onDragLostPointerCapture: (event: React.PointerEvent<HTMLButtonElement>) => void
  onDragKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void
  removing: boolean
  locked: boolean
  dragMode: AccountDragMode | null
  sortable: boolean
  dropBefore: boolean
  dropAfter: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const dragInteractive = sortable && (!locked || dragMode !== null)
  const dropLineClass =
    'pointer-events-none absolute inset-x-3 z-20 h-0.5 rounded-full bg-primary shadow-[0_0_0_2px_var(--background)]'

  return (
    <li
      data-account-id={account.id}
      data-dragging={dragMode ?? undefined}
      className={cn(
        'relative flex items-center gap-2 px-3 py-3 transition-[opacity,background-color,box-shadow] duration-150',
        dragMode === 'pointer' && 'bg-muted/30 opacity-40',
        dragMode === 'keyboard' && 'z-10 bg-primary/8 ring-2 ring-primary ring-inset'
      )}
    >
      {dropBefore && (
        <span
          aria-hidden="true"
          data-drop-indicator="before"
          className={cn(dropLineClass, '-top-px')}
        />
      )}
      {dropAfter && (
        <span
          aria-hidden="true"
          data-drop-indicator="after"
          className={cn(dropLineClass, '-bottom-px')}
        />
      )}
      <button
        type="button"
        className={cn(
          'no-drag grid h-9 w-7 shrink-0 touch-none place-items-center rounded-md text-muted-foreground transition-colors outline-none select-none',
          !sortable && 'cursor-default opacity-35',
          sortable &&
            dragInteractive &&
            'cursor-grab hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing',
          sortable && !dragInteractive && dragMode === null && 'cursor-default opacity-40',
          dragMode !== null && 'bg-primary/10 text-primary'
        )}
        aria-label={t('accounts.dragHandle', { email: account.email })}
        aria-describedby={sortable ? 'account-reorder-instructions' : undefined}
        aria-disabled={!dragInteractive && dragMode === null}
        tabIndex={!sortable || (locked && dragMode === null) ? -1 : 0}
        onPointerDown={onDragPointerDown}
        onPointerMove={onDragPointerMove}
        onPointerUp={onDragPointerUp}
        onPointerCancel={onDragPointerCancel}
        onLostPointerCapture={onDragLostPointerCapture}
        onKeyDown={onDragKeyDown}
      >
        <GripVerticalIcon aria-hidden="true" className="pointer-events-none size-4" />
      </button>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate px-2 text-sm font-semibold text-foreground">
          {account.label?.trim() || account.username || account.email}
        </p>
        <p className="truncate px-2 text-xs text-muted-foreground">
          {account.email} · {providerLabel(t, account.provider)}
          {account.fetchWindow
            ? ` · ${
                account.fetchWindow === 'all'
                  ? t(
                      FETCH_WINDOWS.find((w) => w.value === account.fetchWindow)?.labelKey ??
                        'accounts.windowAll'
                    )
                  : t('accounts.fetchWindowLabel', {
                      window: t(
                        FETCH_WINDOWS.find((w) => w.value === account.fetchWindow)?.labelKey ??
                          'accounts.window7'
                      )
                    })
              }`
            : ''}
        </p>
      </div>
      <AddAccountDialog
        account={account}
        onUpdated={onChange}
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('accounts.editFor', { email: account.email })}
            disabled={removing || locked}
          >
            <PencilIcon aria-hidden="true" />
          </Button>
        }
      />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onRemove}
        disabled={removing || locked}
        aria-label={t('accounts.remove', { email: account.email })}
      >
        {removing ? <Loader2Icon className="motion-safe:animate-spin" /> : <Trash2Icon />}
      </Button>
    </li>
  )
}

function AccountCheck({
  account,
  serverIssue
}: {
  account: Account
  serverIssue: boolean
}): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const { pendingLabel, run } = useAccountSetup()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!serverIssue) input.current?.focus()
  }, [serverIssue])
  async function update(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!password || pendingLabel) return
    setError(null)
    setSaved(false)
    try {
      await run((operationId) =>
        window.api.accounts.updatePassword(account.id, password, operationId)
      )
      setSaved(true)
      setPassword('')
    } catch (err) {
      setError(errorMessage(err))
    }
  }
  if (serverIssue) {
    return (
      <section className="space-y-3 rounded-xl bg-muted/55 p-4" data-account-check={account.id}>
        <div>
          <h3 className="text-sm font-semibold">
            {t('mailSync.checkAccount')} · {account.label || account.email}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">{account.email}</p>
        </div>
        <p className="text-sm text-muted-foreground">{t('mailSync.server')}</p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <dt className="font-medium">IMAP</dt>
          <dd>
            {account.imap.host}:{account.imap.port} · {account.imap.encryption}
          </dd>
          <dt className="font-medium">SMTP</dt>
          <dd>
            {account.smtp.host}:{account.smtp.port} · {account.smtp.encryption}
          </dd>
        </dl>
        <Link to="/mail/inbox" className="mail-list-action text-primary inline-block text-sm">
          {t('common.back')}
        </Link>
      </section>
    )
  }

  return (
    <form
      onSubmit={update}
      className="space-y-3 rounded-xl bg-muted/55 p-4"
      data-account-check={account.id}
    >
      <div>
        <h3 className="text-sm font-semibold">
          {t('mailSync.checkAccount')} · {account.label || account.email}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">{account.email}</p>
      </div>
      <label htmlFor="account-replacement-password" className="block max-w-sm space-y-1">
        <span className="text-xs font-medium">{t('accounts.appPassword')}</span>
        <Input
          id="account-replacement-password"
          ref={input}
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value)
            setSaved(false)
          }}
          disabled={pendingLabel !== null}
        />
        <span className="text-xs text-muted-foreground">{t('accounts.checkCredentialsHint')}</span>
      </label>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('accounts.credentialsSaved')}
        </p>
      )}
      <Button type="submit" size="sm" disabled={!password || pendingLabel !== null}>
        {pendingLabel && <Loader2Icon className="motion-safe:animate-spin" />}
        {t(pendingLabel ?? 'accounts.updateCredentials')}
      </Button>
    </form>
  )
}

export function AccountsSection(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [reordering, setReordering] = useState(false)
  const [drag, setDrag] = useState<AccountDragState | null>(null)
  const [reorderAnnouncement, setReorderAnnouncement] = useState('')
  const listRef = useRef<HTMLUListElement>(null)
  const dragRef = useRef<AccountDragState | null>(null)
  const pointerStartRef = useRef<{
    accountId: string
    originalIndex: number
    pointerId: number
    startX: number
    startY: number
    handle: HTMLButtonElement
  } | null>(null)
  const lastPointerYRef = useRef(0)
  /** The account just added, held until the dialog's confirmation is closed. */
  const [addedAccount, setAddedAccount] = useState<Account | null>(null)
  const dragMode = drag?.mode ?? null
  const dragActive = drag !== null
  const sortable = Boolean(accounts && accounts.length > 1)
  const interactionLocked = reordering || drag !== null || removingId !== null

  const applyDrag = useCallback((next: AccountDragState | null): void => {
    dragRef.current = next
    setDrag(next)
  }, [])

  useEffect(() => {
    void loadAttempt
    let cancelled = false
    window.api.accounts
      .list()
      .then((list) => {
        if (!cancelled) setAccounts(list)
      })
      .catch((error) => {
        if (!cancelled) setLoadError(errorMessage(error))
      })
    return () => {
      cancelled = true
    }
  }, [loadAttempt, errorMessage])

  useEffect(() => {
    if (dragMode !== 'pointer') return
    let frame = 0
    const tick = (): void => {
      const list = listRef.current
      const scroller = scrollContainerFor(list)
      if (scroller) {
        const bounds = scroller.getBoundingClientRect()
        const pointerY = lastPointerYRef.current
        const edge = Math.min(AUTO_SCROLL_EDGE_PX, Math.max(24, bounds.height / 4))
        let speed = 0
        if (pointerY < bounds.top + edge) {
          speed = -Math.round(((bounds.top + edge - pointerY) / edge) * AUTO_SCROLL_MAX_PX)
        } else if (pointerY > bounds.bottom - edge) {
          speed = Math.round(((pointerY - (bounds.bottom - edge)) / edge) * AUTO_SCROLL_MAX_PX)
        }
        speed = Math.max(-AUTO_SCROLL_MAX_PX, Math.min(AUTO_SCROLL_MAX_PX, speed))
        if (speed !== 0) {
          const maxScroll = scroller.scrollHeight - scroller.clientHeight
          const nextScroll = Math.max(0, Math.min(maxScroll, scroller.scrollTop + speed))
          if (nextScroll !== scroller.scrollTop) {
            scroller.scrollTop = nextScroll
            const boundary = dropBoundaryAt(list, pointerY)
            const current = dragRef.current
            if (current?.mode === 'pointer') {
              const targetIndex = targetIndexForBoundary(boundary, current.originalIndex)
              if (current.dropBoundary !== boundary || current.targetIndex !== targetIndex) {
                applyDrag({ ...current, dropBoundary: boundary, targetIndex })
              }
            }
          }
        }
      }
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [dragMode, applyDrag])

  useEffect(() => {
    if (!dragActive) return
    const cancel = (): void => {
      const pending = pointerStartRef.current
      if (pending?.handle.hasPointerCapture(pending.pointerId)) {
        pending.handle.releasePointerCapture(pending.pointerId)
      }
      pointerStartRef.current = null
      const active = dragRef.current
      if (!active) return
      applyDrag(null)
      setReorderAnnouncement(t('accounts.dragCancelled', { email: active.email }))
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      cancel()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', cancel)
    }
  }, [dragActive, applyDrag, t])

  async function handleRemove(id: string): Promise<void> {
    if (removingId || reordering || drag) return
    setRemovingId(id)
    try {
      await window.api.accounts.remove(id)
      setAccounts((current) => (current ? current.filter((a) => a.id !== id) : current))
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setRemovingId(null)
    }
  }

  /** After the confirmation, jump to the new account's inbox where mail lands. */
  function handleAddedDone(): void {
    const account = addedAccount
    setAddedAccount(null)
    if (!account) return
    navigate(`/mail/${account.id}/inbox`)
  }

  function handleUpdate(updated: Account): void {
    setAccounts((current) =>
      current ? current.map((a) => (a.id === updated.id ? updated : a)) : current
    )
  }

  async function reorderAccount(accountId: string, targetIndex: number): Promise<boolean> {
    if (!accounts || reordering || removingId) return false
    const fromIndex = accounts.findIndex((account) => account.id === accountId)
    if (
      fromIndex < 0 ||
      targetIndex < 0 ||
      targetIndex >= accounts.length ||
      fromIndex === targetIndex
    ) {
      return true
    }
    const previous = accounts
    const next = accounts.slice()
    const [moved] = next.splice(fromIndex, 1)
    next.splice(targetIndex, 0, moved)
    setAccounts(next)
    setReordering(true)
    try {
      const saved = await window.api.accounts.reorder(next.map((a) => a.id))
      setAccounts(saved)
      return true
    } catch (err) {
      setAccounts(previous)
      notify.failed(errorMessage(err))
      return false
    } finally {
      setReordering(false)
    }
  }

  function handleDragPointerDown(
    account: Account,
    index: number,
    event: React.PointerEvent<HTMLButtonElement>
  ): void {
    if (!event.isPrimary || event.button !== 0) return
    if (!sortable || reordering || removingId || dragRef.current || pointerStartRef.current) return
    pointerStartRef.current = {
      accountId: account.id,
      originalIndex: index,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      handle: event.currentTarget
    }
    lastPointerYRef.current = event.clientY
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  function handleDragPointerMove(
    account: Account,
    event: React.PointerEvent<HTMLButtonElement>
  ): void {
    const pending = pointerStartRef.current
    if (!pending || pending.accountId !== account.id || pending.pointerId !== event.pointerId) {
      return
    }
    const active = dragRef.current
    if (!active) {
      const distance = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY)
      if (distance < DRAG_THRESHOLD_PX) return
      const row = accountRowElements(listRef.current).find(
        (element) => element.dataset.accountId === account.id
      )
      if (!row) return
      const rect = row.getBoundingClientRect()
      const pointerY = event.clientY
      lastPointerYRef.current = pointerY
      const grabOffsetY = pending.startY - rect.top
      const grabOffsetX = pending.startX - rect.left
      const ghostWidth = Math.min(PREVIEW_MAX_WIDTH, Math.max(180, Math.round(rect.width * 0.56)))
      const boundary = dropBoundaryAt(listRef.current, pointerY)
      applyDrag({
        accountId: account.id,
        email: account.email,
        mode: 'pointer',
        pointerId: event.pointerId,
        originalIndex: pending.originalIndex,
        targetIndex: targetIndexForBoundary(boundary, pending.originalIndex),
        dropBoundary: boundary,
        grabOffsetY,
        grabOffsetX,
        ghostLeft: previewLeftFor(pending.startX, grabOffsetX, ghostWidth),
        ghostTop: pointerY - grabOffsetY,
        ghostWidth
      })
      return
    }
    if (
      active.mode !== 'pointer' ||
      active.accountId !== account.id ||
      active.pointerId !== event.pointerId
    ) {
      return
    }
    lastPointerYRef.current = event.clientY
    const boundary = dropBoundaryAt(listRef.current, event.clientY)
    const targetIndex = targetIndexForBoundary(boundary, active.originalIndex)
    const ghostTop = event.clientY - (active.grabOffsetY ?? 0)
    const ghostLeft = previewLeftFor(
      event.clientX,
      active.grabOffsetX ?? 0,
      active.ghostWidth ?? PREVIEW_MAX_WIDTH
    )
    if (
      active.dropBoundary !== boundary ||
      active.targetIndex !== targetIndex ||
      active.ghostTop !== ghostTop ||
      active.ghostLeft !== ghostLeft
    ) {
      applyDrag({ ...active, dropBoundary: boundary, targetIndex, ghostTop, ghostLeft })
    }
  }

  function finishPointerDrag(pointerId: number, clientY: number, cancelled: boolean): void {
    const pending = pointerStartRef.current
    if (!pending || pending.pointerId !== pointerId) return
    pointerStartRef.current = null
    if (pending.handle.hasPointerCapture(pointerId)) {
      pending.handle.releasePointerCapture(pointerId)
    }
    const current = dragRef.current
    const active = current?.mode === 'pointer' && current.pointerId === pointerId ? current : null
    if (!active) return
    applyDrag(null)
    if (cancelled) {
      setReorderAnnouncement(t('accounts.dragCancelled', { email: active.email }))
      return
    }
    const boundary = dropBoundaryAt(listRef.current, clientY)
    const targetIndex = targetIndexForBoundary(boundary, active.originalIndex)
    if (targetIndex === active.originalIndex) return
    void reorderAccount(active.accountId, targetIndex).then((saved) => {
      if (saved) {
        setReorderAnnouncement(
          t('accounts.dragDropped', { email: active.email, position: targetIndex + 1 })
        )
      }
    })
  }

  function handleDragPointerUp(event: React.PointerEvent<HTMLButtonElement>): void {
    finishPointerDrag(event.pointerId, event.clientY, false)
  }

  function handleDragPointerCancel(event: React.PointerEvent<HTMLButtonElement>): void {
    finishPointerDrag(event.pointerId, event.clientY, true)
  }

  function handleDragLostPointerCapture(event: React.PointerEvent<HTMLButtonElement>): void {
    finishPointerDrag(event.pointerId, lastPointerYRef.current, true)
  }

  function handleDragKeyDown(
    account: Account,
    index: number,
    event: React.KeyboardEvent<HTMLButtonElement>
  ): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const active = dragRef.current
    if (!active) {
      if (!sortable || reordering || removingId) return
      if (event.repeat) return
      if (event.key !== ' ' && event.key !== 'Enter') return
      event.preventDefault()
      event.stopPropagation()
      applyDrag({
        accountId: account.id,
        email: account.email,
        mode: 'keyboard',
        originalIndex: index,
        targetIndex: index,
        dropBoundary: index
      })
      setReorderAnnouncement(
        t('accounts.dragStarted', { email: account.email, total: accounts?.length ?? 0 })
      )
      return
    }
    if (active.mode !== 'keyboard' || active.accountId !== account.id) return
    const total = accounts?.length ?? 0
    if (event.key === 'Tab') {
      event.preventDefault()
      return
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      const delta = event.key === 'ArrowUp' ? -1 : 1
      const targetIndex = Math.max(0, Math.min(total - 1, active.targetIndex + delta))
      if (targetIndex === active.targetIndex) return
      applyDrag({
        ...active,
        targetIndex,
        dropBoundary: boundaryForTargetIndex(targetIndex, active.originalIndex)
      })
      setReorderAnnouncement(
        t('accounts.dragMoved', {
          email: account.email,
          position: targetIndex + 1,
          total
        })
      )
      return
    }
    if (event.key === ' ' || event.key === 'Enter') {
      if (event.repeat) return
      event.preventDefault()
      event.stopPropagation()
      const targetIndex = active.targetIndex
      const originalIndex = active.originalIndex
      applyDrag(null)
      if (targetIndex === originalIndex) {
        setReorderAnnouncement(t('accounts.dragCancelled', { email: account.email }))
        return
      }
      void reorderAccount(account.id, targetIndex).then((saved) => {
        setReorderAnnouncement(
          saved
            ? t('accounts.dragDropped', { email: account.email, position: targetIndex + 1 })
            : t('accounts.dragCancelled', { email: account.email })
        )
      })
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      applyDrag(null)
      setReorderAnnouncement(t('accounts.dragCancelled', { email: account.email }))
    }
  }

  const inspect = search.get('inspect')
  const checkedAccount = accounts?.find((account) => account.id === inspect)
  const dragAccount = drag
    ? (accounts?.find((account) => account.id === drag.accountId) ?? null)
    : null

  return (
    <section className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold">{t('accounts.title')}</h2>
          <p className="text-sm text-muted-foreground">{t('accounts.subtitle')}</p>
          {sortable && (
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
              <GripVerticalIcon aria-hidden="true" className="size-3.5 shrink-0" />
              {t('accounts.reorderHint')}
            </p>
          )}
        </div>
        <AddAccountDialog
          trigger={
            <Button size="sm" disabled={reordering || drag !== null}>
              <PlusIcon />
              {t('accounts.add')}
            </Button>
          }
          onAdded={(account: Account) => {
            setAccounts((current) => [...(current ?? []), account])
            setAddedAccount(account)
          }}
          onDone={handleAddedDone}
        />
      </div>
      {sortable && (
        <p id="account-reorder-instructions" className="sr-only">
          {t('accounts.dragInstructions')}
        </p>
      )}
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {reorderAnnouncement}
      </p>

      {loadError ? (
        <div role="status" className="space-y-2 text-sm text-muted-foreground">
          <p>{loadError}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setLoadError(null)
              setLoadAttempt((value) => value + 1)
            }}
          >
            {t('common.retry')}
          </Button>
        </div>
      ) : accounts === null ? (
        <div className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          {t('common.loading')}
        </div>
      ) : accounts.length === 0 ? (
        <div className="rounded-md border border-dashed px-4 py-8 text-center">
          <MailIcon className="mx-auto mb-2 size-5 text-muted-foreground" />
          <p className="text-sm font-medium">{t('accounts.emptyTitle')}</p>
          <p className="text-xs text-muted-foreground">{t('accounts.emptyBody')}</p>
        </div>
      ) : (
        <ul
          ref={listRef}
          className="relative divide-y rounded-md border"
          aria-busy={reordering}
          aria-label={t('accounts.title')}
        >
          {accounts.map((account, index) => (
            <AccountRow
              key={account.id}
              account={account}
              onChange={handleUpdate}
              onRemove={() => handleRemove(account.id)}
              onDragPointerDown={(event) => handleDragPointerDown(account, index, event)}
              onDragPointerMove={(event) => handleDragPointerMove(account, event)}
              onDragPointerUp={handleDragPointerUp}
              onDragPointerCancel={handleDragPointerCancel}
              onDragLostPointerCapture={handleDragLostPointerCapture}
              onDragKeyDown={(event) => handleDragKeyDown(account, index, event)}
              removing={removingId === account.id}
              locked={interactionLocked}
              dragMode={drag?.accountId === account.id ? drag.mode : null}
              sortable={sortable}
              dropBefore={
                drag !== null &&
                drag.targetIndex !== drag.originalIndex &&
                drag.dropBoundary === index
              }
              dropAfter={
                drag !== null &&
                drag.targetIndex !== drag.originalIndex &&
                drag.dropBoundary === accounts.length &&
                index === accounts.length - 1
              }
            />
          ))}
        </ul>
      )}
      {dragAccount && drag?.mode === 'pointer' && (
        <div
          aria-hidden="true"
          data-drag-preview="true"
          className="pointer-events-none fixed z-50 flex items-center gap-2.5 rounded-md border border-primary/40 bg-popover px-3 py-3 text-popover-foreground shadow-[0_16px_40px_rgb(0_0_0/0.18)] ring-1 ring-primary/20 select-none"
          style={{
            left: drag.ghostLeft,
            top: drag.ghostTop,
            width: drag.ghostWidth
          }}
        >
          <GripVerticalIcon aria-hidden="true" className="size-4 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <div className="truncate px-2 text-sm font-medium">
              {dragAccount.label || dragAccount.email}
            </div>
            <p className="mt-1 truncate px-2 text-xs text-muted-foreground">
              {dragAccount.email} · {providerLabel(t, dragAccount.provider)}
            </p>
          </div>
        </div>
      )}
      {checkedAccount && (
        <AccountCheck
          key={checkedAccount.id}
          account={checkedAccount}
          serverIssue={search.get('reason') === 'server'}
        />
      )}
    </section>
  )
}
