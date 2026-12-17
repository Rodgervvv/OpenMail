import { type Account, accountDisplayName } from '@shared/settings'
import {
  type SmartBoardView as BoardView,
  SMART_BOARDS,
  type SmartBoardId,
  type SmartBoardItem,
  smartBoardRefKey
} from '@shared/smart-boards'
import { CheckIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { toast } from 'sonner'
import { SmartBoardCode } from '@/components/smart-board-code'
import { Button } from '@/components/ui/button'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { useSmartBoardQuery } from '@/hooks/use-smart-board-query'
import { useI18n } from '@/lib/i18n'
import { boardDeadline } from '@/lib/smart-board-display'
import { cn } from '@/lib/utils'
import { MessageReader } from '@/pages/inbox'

const GROUP_PAGE_SIZE = 60
const REFRESH_INTERVAL = 60_000

export function SmartBoardView({
  board,
  view,
  accounts,
  preview = false
}: {
  board: SmartBoardId
  view: BoardView
  accounts: Account[]
  preview?: boolean
}): React.JSX.Element {
  const { t, language, errorMessage } = useI18n()
  const [selection, select] = useState<{ item: string; source: string } | null>(null)
  const [pageSizes, setPageSizes] = useState<Record<string, number>>({})
  const [completing, setCompleting] = useState<Set<string>>(new Set())
  const inFlight = useRef(new Set<string>())
  const items = useMemo(() => view.groups.flatMap(({ items }) => items), [view.groups])
  const selectedItem = items.find((item) => item.key === selection?.item) ?? items[0]
  const selectedMessage =
    selectedItem?.members.find((member) => smartBoardRefKey(member) === selection?.source) ??
    selectedItem?.message
  const readerSelection = useMemo(
    () =>
      selectedMessage
        ? {
            accountId: selectedMessage.accountId,
            folder: selectedMessage.folder,
            uid: selectedMessage.uid,
            uidValidity: selectedMessage.uidValidity
          }
        : null,
    [selectedMessage]
  )
  const accountById = useMemo(
    () => new Map(accounts.map((account) => [account.id, account])),
    [accounts]
  )
  const boardName = t(SMART_BOARDS[board].title)

  const complete = useCallback(
    async (item: SmartBoardItem): Promise<void> => {
      if (preview || inFlight.current.has(item.key)) return
      inFlight.current.add(item.key)
      setCompleting(new Set(inFlight.current))
      try {
        const token = await window.api.smartBoards.complete(
          board,
          item.members.map(({ accountId, uid, uidValidity }) => ({
            accountId,
            uid,
            uidValidity
          }))
        )
        if (token) {
          toast.success(t('boards.completed', { board: boardName }), {
            action: {
              label: t('common.undo'),
              onClick: () => {
                void window.api.smartBoards
                  .undo(board, token)
                  .catch((error) => toast.error(errorMessage(error)))
              }
            }
          })
        }
      } catch (error) {
        toast.error(errorMessage(error))
      } finally {
        inFlight.current.delete(item.key)
        setCompleting(new Set(inFlight.current))
      }
    },
    [board, boardName, errorMessage, preview, t]
  )

  const completeSelected = useCallback(() => {
    if (selectedItem) void complete(selectedItem)
  }, [complete, selectedItem])

  function renderItem(item: SmartBoardItem): React.JSX.Element {
    const { message, verification, deadline } = item
    const selected = selectedItem?.key === item.key
    const subject = message.subject || t('inbox.noSubject')
    const task = board === 'pending' ? message.aiSummary?.trim() : null
    const title = verification?.platform || task || subject
    const account = accountById.get(message.accountId)
    const sender = message.from?.name || message.from?.address || t('inbox.unknownSender')
    return (
      <li
        key={item.key}
        className={cn(
          'group flex min-w-0 items-start gap-1 rounded-lg border border-transparent px-1',
          selected ? 'border-primary/20 bg-primary/10' : 'hover:bg-muted/60'
        )}
      >
        <div className="min-w-0 flex-1">
          <button
            type="button"
            aria-pressed={selected}
            className="no-drag block w-full min-w-0 rounded-md p-2 text-left focus-visible:outline-2 focus-visible:outline-primary"
            onClick={() => select({ item: item.key, source: smartBoardRefKey(message) })}
          >
            <span
              className={cn('block truncate text-sm font-semibold', selected && 'text-primary')}
            >
              {title}
            </span>
            {!verification && (task || message.aiSummary || message.snippet) && (
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {task ? subject : message.aiSummary || message.snippet}
              </span>
            )}
            {!verification && (
              <span className="mt-1 block truncate text-xs text-muted-foreground">
                {sender}
                {account ? ` · ${accountDisplayName(account)}` : ''}
                {item.members.length > 1
                  ? ` · ${t('boards.conversationCount', { count: item.members.length })}`
                  : ''}
              </span>
            )}
            {deadline && (
              <span className="mt-1.5 inline-block rounded bg-amber-500/12 px-1.5 py-0.5 text-xs text-amber-800 dark:text-amber-300">
                {t('boards.deadline', { time: boardDeadline(language, deadline) })}
              </span>
            )}
          </button>
          {verification && (
            <div className="px-2 pb-2">
              <SmartBoardCode item={item} disabled={preview} />
            </div>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="no-drag mt-1 size-7 text-muted-foreground hover:text-primary"
          aria-label={t('boards.completeItem')}
          title={t('boards.completeItem')}
          disabled={preview || completing.has(item.key)}
          onClick={() => void complete(item)}
        >
          <CheckIcon />
        </Button>
      </li>
    )
  }

  return (
    <ResizablePanelGroup orientation="horizontal" className="h-full">
      <ResizablePanel id="smart-board-list" defaultSize="38%" minSize="26%">
        <section aria-label={boardName} className="bg-surface flex h-full min-h-0 flex-col">
          <header className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-b px-3">
            <h1 className="truncate text-sm font-semibold">{boardName}</h1>
            <span className="shrink-0 text-xs text-muted-foreground">
              {t('boards.openCount', { count: view.counts.total })}
            </span>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {items.length === 0 && (
              <p className="p-3 text-sm text-muted-foreground">
                {t(preview ? 'boards.previewEmpty' : 'boards.empty')}
              </p>
            )}
            {view.groups.map((group) => {
              const limit = pageSizes[group.id] ?? GROUP_PAGE_SIZE
              const label = group.label || (group.labelKey && t(group.labelKey))
              return (
                <section key={group.id} className="pt-2">
                  {label && (
                    <h2 className="px-2 pt-1 pb-1 text-xs font-medium text-muted-foreground">
                      {label}
                    </h2>
                  )}
                  <ul className="space-y-px">{group.items.slice(0, limit).map(renderItem)}</ul>
                  {limit < group.items.length && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="no-drag mt-1"
                      onClick={() =>
                        setPageSizes((previous) => ({
                          ...previous,
                          [group.id]: limit + GROUP_PAGE_SIZE
                        }))
                      }
                    >
                      {t('boards.more')}
                    </Button>
                  )}
                </section>
              )
            })}
          </div>
        </section>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="smart-board-reader" defaultSize="62%" minSize="35%">
        <div className="bg-surface flex h-full min-h-0 flex-col">
          {selectedItem && selectedItem.members.length > 1 && (
            <label className="flex min-w-0 shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
              <span className="shrink-0">
                {t('boards.conversationCount', { count: selectedItem.members.length })}
              </span>
              <select
                className="no-drag min-w-0 flex-1 truncate rounded-md bg-background px-1 py-1 text-foreground"
                value={selectedMessage ? smartBoardRefKey(selectedMessage) : ''}
                onChange={(event) => select({ item: selectedItem.key, source: event.target.value })}
              >
                {selectedItem.members.map((message) => (
                  <option key={smartBoardRefKey(message)} value={smartBoardRefKey(message)}>
                    {message.subject || t('inbox.noSubject')}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="min-h-0 flex-1">
            <MessageReader
              key={selectedMessage ? smartBoardRefKey(selectedMessage) : 'empty'}
              selected={readerSelection}
              preview={selectedMessage}
              accounts={accounts}
              onMessageAction={completeSelected}
              senderGroupName={null}
              senderView={false}
              senderPosition={null}
              boardItem={selectedItem}
              readOnlyPreview={preview}
            />
          </div>
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}

export function SmartBoardPage({ board }: { board: SmartBoardId }): React.JSX.Element {
  const { t } = useI18n()
  const [accounts, setAccounts] = useState<Account[]>([])
  const read = useCallback(() => window.api.smartBoards.view(board, true), [board])
  const { value, error, retry } = useSmartBoardQuery(read, REFRESH_INTERVAL)
  useEffect(() => {
    let current = true
    function reload(): void {
      void window.api.accounts
        .list()
        .then((list) => {
          if (current) setAccounts(list)
        })
        .catch(() => {})
    }
    reload()
    const off = window.api.messages.onChanged(reload)
    return () => {
      current = false
      off()
    }
  }, [])
  if (value && !value.enabled) return <Navigate to="/mail/inbox" replace />
  if (!value) {
    return (
      <div className="bg-surface flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
        <p role="status">{t(error ? 'boards.loadFailed' : 'common.loading')}</p>
        {error && (
          <Button variant="outline" size="sm" onClick={retry}>
            {t('common.retry')}
          </Button>
        )}
      </div>
    )
  }
  return <SmartBoardView key={board} board={board} view={value} accounts={accounts} />
}
