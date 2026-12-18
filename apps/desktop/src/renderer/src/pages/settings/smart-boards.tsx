import { type Account, isAiUsable } from '@shared/settings'
import {
  BOARD_DESCRIPTION_LIMIT,
  type SmartBoardDefinition,
  type SmartBoardPreview
} from '@shared/smart-boards'
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  Loader2Icon,
  PlusIcon,
  RotateCcwIcon,
  SparklesIcon,
  Trash2Icon
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'
import { smartBoardIconComponent, smartBoardTitle } from '@/lib/smart-board-display'
import { cn } from '@/lib/utils'
import { SmartBoardView } from '@/pages/smart-board'

const EXAMPLES = {
  important: '收录重要工作邮件，把账号安全提醒分到「账号安全」，其他重要邮件放在下面。',
  pending: '只看需要我回复、决定或确认的邮件，按截止时间排序。',
  verification: '显示所有登录和验证码邮件，按平台分组，过期的放在下方。',
  new: '收集最近 90 天的生活账单，按待付和已付分组；第二栏显示账单列表，第三栏显示金额、到期日和原邮件。'
}

export function SettingsSmartBoardsPage(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [boards, setBoards] = useState<SmartBoardDefinition[] | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [aiReady, setAiReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [selectedId, setSelectedId] = useState<string>('important')
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [toggling, setToggling] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [applying, setApplying] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [preview, setPreview] = useState<SmartBoardPreview | null>(null)
  const active = useRef(false)
  const editor = useRef<HTMLTextAreaElement>(null)

  const ordered = useMemo(
    () => [...(boards ?? [])].sort((left, right) => left.position - right.position),
    [boards]
  )
  const selected =
    selectedId === 'new' ? null : (ordered.find((board) => board.id === selectedId) ?? null)
  const prompt =
    selectedId === 'new' ? (edits.new ?? '') : (edits[selectedId] ?? selected?.description ?? '')

  const reloadBoards = useCallback(async (): Promise<SmartBoardDefinition[]> => {
    const next = await window.api.smartBoards.settings()
    if (active.current) {
      setBoards(next)
      setSelectedId((current) => {
        if (current === 'new' || next.some((board) => board.id === current)) return current
        return next.find((board) => board.id === 'important')?.id ?? next[0]?.id ?? 'new'
      })
    }
    return next
  }, [])

  useEffect(() => {
    void retry
    active.current = true
    let disposed = false
    void Promise.all([
      window.api.smartBoards.settings(),
      window.api.settings.get(),
      window.api.accounts.list()
    ])
      .then(([boardList, aiSettings, accountList]) => {
        if (disposed) return
        setBoards(boardList)
        setAiReady(isAiUsable(aiSettings))
        setAccounts(accountList)
        setFailed(false)
        setSelectedId((current) =>
          current === 'new' || boardList.some((board) => board.id === current)
            ? current
            : (boardList.find((board) => board.id === 'important')?.id ?? boardList[0]?.id ?? 'new')
        )
      })
      .catch(() => {
        if (!disposed) setFailed(true)
      })
    return () => {
      disposed = true
      active.current = false
    }
  }, [retry])

  useEffect(() => {
    return window.api.smartBoards.onChanged(() => {
      void reloadBoards().catch(() => {})
    })
  }, [reloadBoards])

  async function toggle(board: SmartBoardDefinition): Promise<void> {
    if (toggling !== null) return
    setToggling(board.id)
    try {
      setBoards(await window.api.smartBoards.setEnabled(board.id, !board.enabled))
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setToggling(null)
    }
  }

  async function generate(): Promise<void> {
    if (!aiReady || generating || !prompt.trim()) return
    setGenerating(true)
    try {
      const result = await window.api.smartBoards.generate({
        boardId: selectedId === 'new' ? undefined : selectedId,
        description: prompt.trim()
      })
      if (active.current) setPreview(result)
    } catch (error) {
      if (active.current) notify.failed(errorMessage(error))
    } finally {
      if (active.current) setGenerating(false)
    }
  }

  async function apply(): Promise<void> {
    if (!preview || applying) return
    setApplying(true)
    try {
      const saved = await window.api.smartBoards.apply(preview.token)
      if (!active.current) return
      await reloadBoards()
      setEdits((current) => {
        const next = { ...current }
        delete next[saved.id]
        delete next.new
        return next
      })
      setSelectedId(saved.id)
      setPreview(null)
      notify.completed(t(saved.enabled ? 'boards.applied' : 'boards.appliedHidden'))
    } catch (error) {
      if (active.current) notify.failed(errorMessage(error))
    } finally {
      if (active.current) setApplying(false)
    }
  }

  async function duplicate(): Promise<void> {
    if (!selected || busyAction) return
    setBusyAction('duplicate')
    try {
      const created = await window.api.smartBoards.duplicate(selected.id)
      await reloadBoards()
      setSelectedId(created.id)
      notify.completed(t('boards.duplicated'))
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusyAction(null)
    }
  }

  async function remove(): Promise<void> {
    if (!selected || selected.builtIn || busyAction) return
    if (!window.confirm(t('boards.removeConfirm', { board: smartBoardTitle(selected, t) }))) return
    setBusyAction('remove')
    try {
      setBoards(await window.api.smartBoards.remove(selected.id))
      setSelectedId('important')
      notify.completed(t('boards.removed'))
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusyAction(null)
    }
  }

  async function resetDefault(): Promise<void> {
    if (!selected?.builtIn || busyAction) return
    setBusyAction('reset')
    try {
      const saved = await window.api.smartBoards.resetDefault(selected.id)
      await reloadBoards()
      setEdits((current) => ({ ...current, [saved.id]: saved.description }))
      notify.completed(t('boards.resetDone'))
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusyAction(null)
    }
  }

  async function move(board: SmartBoardDefinition, offset: -1 | 1): Promise<void> {
    if (busyAction) return
    const index = ordered.findIndex((item) => item.id === board.id)
    const target = index + offset
    if (index < 0 || target < 0 || target >= ordered.length) return
    const next = ordered.slice()
    ;[next[index], next[target]] = [next[target], next[index]]
    setBusyAction('reorder')
    try {
      setBoards(await window.api.smartBoards.reorder(next.map((item) => item.id)))
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <section className="space-y-5">
      <header className="space-y-1">
        <h2 className="text-xl font-semibold">{t('settings.navSmartBoards')}</h2>
        <p className="text-sm text-muted-foreground">{t('boards.settingsHint')}</p>
      </header>

      {!boards ? (
        <div className="space-y-2 text-sm text-muted-foreground">
          <p role="status">{t(failed ? 'boards.loadFailed' : 'common.loading')}</p>
          {failed && (
            <Button variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>
              {t('common.retry')}
            </Button>
          )}
        </div>
      ) : (
        <div className="grid items-start gap-4 min-[920px]:grid-cols-[minmax(16rem,0.82fr)_minmax(0,1.35fr)]">
          <aside className="min-w-0 space-y-3 rounded-xl border bg-card p-3">
            <Button
              type="button"
              variant={selectedId === 'new' ? 'default' : 'outline'}
              className="w-full justify-start gap-2"
              disabled={generating}
              onClick={() => setSelectedId('new')}
            >
              <PlusIcon />
              {t('boards.new')}
            </Button>
            <div className="space-y-2">
              {ordered.map((board, index) => {
                const Icon = smartBoardIconComponent(board.icon)
                const title = smartBoardTitle(board, t)
                return (
                  <div
                    key={board.id}
                    className={cn(
                      'flex min-w-0 items-center gap-1 rounded-lg border bg-background/70 px-1.5',
                      board.id === selectedId && 'border-primary/45 bg-primary/8'
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={board.id === selectedId}
                      disabled={generating}
                      className="no-drag flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2.5 text-left hover:bg-muted/70 focus-visible:outline-2 focus-visible:outline-primary"
                      onClick={() => setSelectedId(board.id)}
                    >
                      <Icon className="size-4 shrink-0 text-primary" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{title}</span>
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">
                          {t(board.builtIn ? 'boards.builtIn' : 'boards.custom')}
                        </span>
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center">
                      <button
                        type="button"
                        className="no-drag grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-30"
                        aria-label={t('boards.moveUp', { board: title })}
                        disabled={index === 0 || busyAction !== null}
                        onClick={() => void move(board, -1)}
                      >
                        <ArrowUpIcon className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        className="no-drag grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-30"
                        aria-label={t('boards.moveDown', { board: title })}
                        disabled={index === ordered.length - 1 || busyAction !== null}
                        onClick={() => void move(board, 1)}
                      >
                        <ArrowDownIcon className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={board.enabled}
                        aria-label={t('boards.enable', { board: title })}
                        disabled={toggling !== null}
                        className="no-drag grid size-9 shrink-0 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                        onClick={() => void toggle(board)}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            'relative h-5 w-9 rounded-full bg-muted-foreground/35 transition-colors',
                            board.enabled && 'bg-primary'
                          )}
                        >
                          <span
                            className={cn(
                              'absolute top-0.5 left-0.5 size-4 rounded-full bg-background transition-transform',
                              board.enabled && 'translate-x-4'
                            )}
                          />
                        </span>
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
            <p className="px-1 text-xs leading-relaxed text-muted-foreground">
              {t('boards.manageHint')}
            </p>
          </aside>

          <form
            className="min-w-0 space-y-4 rounded-xl border bg-card p-4"
            onSubmit={(event) => {
              event.preventDefault()
              void generate()
            }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-semibold">
                  {selected ? smartBoardTitle(selected, t) : t('boards.new')}
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  {selected
                    ? t(selected.builtIn ? 'boards.editBuiltInHint' : 'boards.editCustomHint')
                    : t('boards.newHint')}
                </p>
              </div>
              {selected && (
                <span className="shrink-0 rounded-md bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                  {selected.enabled ? t('boards.visibleInSidebar') : t('boards.hiddenFromSidebar')}
                </span>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="smart-board-description">{t('boards.description')}</Label>
              <Textarea
                id="smart-board-description"
                ref={editor}
                value={prompt}
                rows={7}
                maxLength={BOARD_DESCRIPTION_LIMIT}
                disabled={generating}
                placeholder={t('boards.descriptionPlaceholder')}
                onChange={(event) =>
                  setEdits((current) => ({ ...current, [selectedId]: event.target.value }))
                }
              />
              <button
                type="button"
                disabled={generating}
                className="no-drag rounded-sm text-xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                onClick={() => {
                  const example =
                    selectedId === 'new'
                      ? EXAMPLES.new
                      : selectedId === 'important' ||
                          selectedId === 'pending' ||
                          selectedId === 'verification'
                        ? EXAMPLES[selectedId]
                        : EXAMPLES.new
                  setEdits((current) => ({ ...current, [selectedId]: example }))
                  editor.current?.focus()
                }}
              >
                {t('boards.useExample')}
              </button>
            </div>

            <p className="text-xs leading-relaxed text-muted-foreground">
              {t(aiReady ? 'boards.generationScope' : 'boards.aiRequired')}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={!aiReady || !prompt.trim() || generating}>
                {generating ? <Loader2Icon className="animate-spin" /> : <SparklesIcon />}
                {t(generating ? 'boards.generating' : 'boards.generate')}
              </Button>
              {!aiReady && (
                <Button asChild variant="ghost" size="sm">
                  <Link to="/settings/ai">{t('boards.configureAi')}</Link>
                </Button>
              )}
            </div>

            {selected && (
              <div className="flex flex-wrap gap-2 border-t pt-4">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void duplicate()}
                >
                  <CopyIcon />
                  {t('boards.duplicate')}
                </Button>
                {selected.builtIn ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void resetDefault()}
                  >
                    <RotateCcwIcon />
                    {t('boards.resetDefault')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void remove()}
                  >
                    <Trash2Icon />
                    {t('boards.remove')}
                  </Button>
                )}
              </div>
            )}
          </form>
        </div>
      )}

      <Dialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open && !applying) setPreview(null)
        }}
      >
        {preview && (
          <DialogContent
            showCloseButton={false}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              editor.current?.focus()
            }}
            className="flex h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[calc(100%-2rem)]"
          >
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-primary/8 px-4 py-3">
              <div className="min-w-0 space-y-1">
                <DialogTitle className="text-sm text-primary">
                  {t('boards.previewTitle', { board: smartBoardTitle(preview.definition, t) })}
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {t('boards.previewCoverage', {
                    scanned: preview.view.scanned,
                    matches: preview.view.counts.total,
                    groups: preview.view.groups.length
                  })}
                </DialogDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={applying}
                  onClick={() => setPreview(null)}
                >
                  <ArrowLeftIcon />
                  {t('boards.edit')}
                </Button>
                <Button size="sm" disabled={applying} onClick={() => void apply()}>
                  {applying ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
                  {t(
                    applying
                      ? 'boards.applying'
                      : preview.newBoard
                        ? 'boards.saveAndEnable'
                        : 'boards.apply'
                  )}
                </Button>
              </div>
            </header>
            <div className="min-h-0 flex-1">
              <SmartBoardView
                key={preview.token}
                board={preview.definition.id}
                view={preview.view}
                accounts={accounts}
                preview
              />
            </div>
          </DialogContent>
        )}
      </Dialog>
    </section>
  )
}
