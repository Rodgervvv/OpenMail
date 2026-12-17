import type { MessageKey } from '@shared/i18n'
import { type Account, isAiUsable } from '@shared/settings'
import {
  BOARD_DESCRIPTION_LIMIT,
  SMART_BOARD_IDS,
  SMART_BOARDS,
  type SmartBoardId,
  type SmartBoardPreview,
  type SmartBoardSettings
} from '@shared/smart-boards'
import { ArrowLeftIcon, CheckIcon, Loader2Icon, SparklesIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/lib/i18n'
import { SMART_BOARD_ICONS } from '@/lib/smart-board-display'
import { cn } from '@/lib/utils'
import { SmartBoardView } from '@/pages/smart-board'

const EXAMPLES: Record<SmartBoardId, MessageKey> = {
  important: 'boards.importantExample',
  pending: 'boards.pendingExample',
  verification: 'boards.verificationExample'
}

export function SettingsSmartBoardsPage(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const navigate = useNavigate()
  const [settings, setSettings] = useState<SmartBoardSettings | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [aiReady, setAiReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [board, setBoard] = useState<SmartBoardId>('pending')
  const [edits, setEdits] = useState<Partial<Record<SmartBoardId, string>>>({})
  const [toggling, setToggling] = useState<SmartBoardId | null>(null)
  const [generating, setGenerating] = useState(false)
  const [applying, setApplying] = useState(false)
  const [preview, setPreview] = useState<SmartBoardPreview | null>(null)
  const active = useRef(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const description = edits[board] ?? settings?.[board].description ?? ''

  useEffect(() => {
    void retry
    active.current = true
    let disposed = false
    void Promise.all([
      window.api.smartBoards.settings(),
      window.api.settings.get(),
      window.api.accounts.list()
    ])
      .then(([boardSettings, aiSettings, accountList]) => {
        if (disposed) return
        setSettings(boardSettings)
        setAiReady(isAiUsable(aiSettings))
        setAccounts(accountList)
        setFailed(false)
      })
      .catch(() => {
        if (!disposed) setFailed(true)
      })
    return () => {
      disposed = true
      active.current = false
    }
  }, [retry])

  async function toggle(id: SmartBoardId): Promise<void> {
    if (!settings || toggling !== null) return
    setToggling(id)
    try {
      setSettings(await window.api.smartBoards.setEnabled(id, !settings[id].enabled))
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setToggling(null)
    }
  }

  async function generate(): Promise<void> {
    if (!aiReady || generating || !description.trim()) return
    setGenerating(true)
    try {
      const result = await window.api.smartBoards.generate(board, description.trim())
      if (active.current) setPreview(result)
    } catch (error) {
      if (active.current) toast.error(errorMessage(error))
    } finally {
      if (active.current) setGenerating(false)
    }
  }

  async function apply(): Promise<void> {
    if (!preview || applying) return
    setApplying(true)
    try {
      await window.api.smartBoards.apply(preview.board, preview.token)
      if (!active.current) return
      const applied = await window.api.smartBoards.settings()
      if (!active.current) return
      setSettings(applied)
      setPreview(null)
      const enabled = applied[preview.board].enabled
      toast.success(t(enabled ? 'boards.applied' : 'boards.appliedHidden'))
      if (enabled) navigate(SMART_BOARDS[preview.board].path)
    } catch (error) {
      if (active.current) toast.error(errorMessage(error))
    } finally {
      if (active.current) setApplying(false)
    }
  }

  return (
    <section className="space-y-5">
      <header className="space-y-1">
        <h2 className="text-xl font-semibold">{t('settings.navSmartBoards')}</h2>
        <p className="text-sm text-muted-foreground">{t('boards.settingsHint')}</p>
      </header>

      {!settings ? (
        <div className="space-y-2 text-sm text-muted-foreground">
          <p role="status">{t(failed ? 'boards.loadFailed' : 'common.loading')}</p>
          {failed && (
            <Button variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>
              {t('common.retry')}
            </Button>
          )}
        </div>
      ) : (
        <div className="grid items-start gap-4 min-[920px]:grid-cols-[minmax(12rem,0.9fr)_minmax(0,1.5fr)]">
          <div className="grid gap-2">
            {SMART_BOARD_IDS.map((id) => {
              const meta = SMART_BOARDS[id]
              const Icon = SMART_BOARD_ICONS[id]
              const enabled = settings[id].enabled
              return (
                <div
                  key={id}
                  className={cn(
                    'flex min-w-0 items-center gap-1 rounded-lg border bg-card px-1.5',
                    id === board && 'border-primary/45 bg-primary/8'
                  )}
                >
                  <button
                    type="button"
                    aria-pressed={id === board}
                    disabled={generating}
                    className="no-drag flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-3 text-left hover:bg-muted/70 focus-visible:outline-2 focus-visible:outline-primary"
                    onClick={() => setBoard(id)}
                  >
                    <Icon className="size-4 shrink-0 text-primary" />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{t(meta.title)}</span>
                      <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                        {t(meta.detail)}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label={t('boards.enable', { board: t(meta.title) })}
                    disabled={toggling !== null}
                    className="no-drag grid size-10 shrink-0 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                    onClick={() => void toggle(id)}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'relative h-5 w-9 rounded-full bg-muted-foreground/35 transition-colors',
                        enabled && 'bg-primary'
                      )}
                    >
                      <span
                        className={cn(
                          'absolute top-0.5 left-0.5 size-4 rounded-full bg-background transition-transform',
                          enabled && 'translate-x-4'
                        )}
                      />
                    </span>
                  </button>
                </div>
              )
            })}
          </div>

          <form
            className="min-w-0 space-y-3 rounded-xl border bg-card p-4"
            onSubmit={(event) => {
              event.preventDefault()
              void generate()
            }}
          >
            <h3 className="text-base font-semibold">{t(SMART_BOARDS[board].title)}</h3>
            <div className="space-y-1.5">
              <Label htmlFor="smart-board-description">{t('boards.description')}</Label>
              <Textarea
                id="smart-board-description"
                ref={editor}
                value={description}
                rows={5}
                maxLength={BOARD_DESCRIPTION_LIMIT}
                disabled={generating}
                placeholder={t('boards.descriptionPlaceholder')}
                onChange={(event) => setEdits({ ...edits, [board]: event.target.value })}
              />
              <button
                type="button"
                disabled={generating}
                className="no-drag rounded-sm text-xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                onClick={() => {
                  setEdits({ ...edits, [board]: t(EXAMPLES[board]) })
                  editor.current?.focus()
                }}
              >
                {t('boards.useExample')}
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(aiReady ? 'boards.generationScope' : 'boards.aiRequired')}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={!aiReady || !description.trim() || generating}
              >
                {generating ? <Loader2Icon className="animate-spin" /> : <SparklesIcon />}
                {t(generating ? 'boards.generating' : 'boards.generate')}
              </Button>
              {!aiReady && (
                <Button asChild variant="ghost" size="sm">
                  <Link to="/settings/ai">{t('boards.configureAi')}</Link>
                </Button>
              )}
            </div>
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
                  {t('boards.previewTitle', { board: t(SMART_BOARDS[preview.board].title) })}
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
                  {t(applying ? 'boards.applying' : 'boards.apply')}
                </Button>
              </div>
            </header>
            <div className="flex min-h-0 flex-1">
              <aside
                className="hidden w-40 shrink-0 space-y-1 border-r bg-sidebar p-2 md:block"
                aria-label={t('settings.navSmartBoards')}
              >
                <p className="p-2 text-xs text-muted-foreground">{t('settings.navSmartBoards')}</p>
                {SMART_BOARD_IDS.filter(
                  (id) => preview.overview[id].enabled || id === preview.board
                ).map((id) => {
                  const Icon = SMART_BOARD_ICONS[id]
                  return (
                    <div
                      key={id}
                      className={cn(
                        'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm',
                        id === preview.board && 'bg-primary/10 text-primary'
                      )}
                    >
                      <Icon className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{t(SMART_BOARDS[id].title)}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {preview.overview[id].total}
                      </span>
                    </div>
                  )
                })}
              </aside>
              <div className="min-w-0 flex-1">
                <SmartBoardView
                  key={preview.token}
                  board={preview.board}
                  view={preview.view}
                  accounts={accounts}
                  preview
                />
              </div>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </section>
  )
}
