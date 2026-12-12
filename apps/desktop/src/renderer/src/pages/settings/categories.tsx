import {
  CATEGORY_ACTIONS,
  CATEGORY_COUNT_MODE_DEFAULT,
  CATEGORY_COUNT_MODES,
  CATEGORY_ICON_DEFAULT,
  type Category,
  type CategoryAction,
  type CategoryActionKind,
  type CategoryCountMode,
  type UiSettings
} from '@shared/settings'
import { CheckIcon, ChevronDownIcon, Loader2Icon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ALL_CATEGORY_ICONS, categoryIconComponent } from '@/lib/category-icon'
import { type TFunction, useI18n, useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

function IconPicker({
  value,
  onChange,
  ariaLabel
}: {
  value: string
  onChange: (name: string) => void
  ariaLabel?: string
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const Current = categoryIconComponent(value)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return ALL_CATEGORY_ICONS
    return ALL_CATEGORY_ICONS.filter((e) => e.name.toLowerCase().includes(q))
  }, [query])

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={ariaLabel ?? t('categories.iconPick')}
          className="shrink-0"
        >
          <Current className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-2" align="start">
        <Input
          placeholder={t('categories.iconSearch')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="mb-2 h-8"
          autoFocus
        />
        <div className="grid max-h-64 grid-cols-8 gap-1 overflow-y-auto">
          {filtered.slice(0, 400).map((entry) => {
            const selected = entry.name === value
            const Icon = entry.Component
            return (
              <button
                key={entry.name}
                type="button"
                title={entry.name}
                onClick={() => {
                  onChange(entry.name)
                  setOpen(false)
                }}
                className={cn(
                  'flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
                  selected && 'bg-accent text-foreground ring-2 ring-ring'
                )}
              >
                <Icon className="size-4" />
              </button>
            )
          })}
        </div>
        {filtered.length === 0 && (
          <p className="p-2 text-center text-xs text-muted-foreground">
            {t('categories.iconNone')}
          </p>
        )}
        {filtered.length > 400 && (
          <p className="mt-1 text-xs text-muted-foreground">
            {t('categories.iconLimit', { total: filtered.length })}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}

function AutoTextarea(props: React.ComponentProps<typeof Textarea>): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure whenever the controlled value changes
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [props.value])
  return <Textarea {...props} ref={ref} />
}

type SaveState = 'idle' | 'loading' | 'error'

type DraftCategory = Category

function newCategory(): DraftCategory {
  return {
    id: crypto.randomUUID(),
    name: '',
    instructions: '',
    action: { kind: 'none' },
    icon: CATEGORY_ICON_DEFAULT,
    countMode: CATEGORY_COUNT_MODE_DEFAULT
  }
}

/**
 * Change the action's `kind` while keeping any parameter value already typed
 * for the param-bearing kinds. Lets the user flip between "Move to folder" and
 * "Run a command" without losing what they typed if they toggle back.
 */
function switchActionKind(current: CategoryAction, nextKind: CategoryActionKind): CategoryAction {
  const folder = current.kind === 'moveToFolder' ? current.folder : ''
  const command = current.kind === 'runCommand' ? current.command : ''
  switch (nextKind) {
    case 'moveToFolder':
      return { kind: 'moveToFolder', folder }
    case 'runCommand':
      return { kind: 'runCommand', command }
    default:
      return { kind: nextKind }
  }
}

function actionsEqual(a: CategoryAction, b: CategoryAction): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'moveToFolder' && b.kind === 'moveToFolder') return a.folder === b.folder
  if (a.kind === 'runCommand' && b.kind === 'runCommand') return a.command === b.command
  return true
}

function sameList(a: DraftCategory[], b: DraftCategory[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (
      x.id !== y.id ||
      x.name !== y.name ||
      x.instructions !== y.instructions ||
      x.icon !== y.icon ||
      x.countMode !== y.countMode ||
      !actionsEqual(x.action, y.action)
    ) {
      return false
    }
  }
  return true
}

function actionParamMissing(action: CategoryAction): boolean {
  if (action.kind === 'moveToFolder') return action.folder.trim().length === 0
  if (action.kind === 'runCommand') return action.command.trim().length === 0
  return false
}

function actionHint(t: TFunction, kind: CategoryActionKind): string {
  const entry = CATEGORY_ACTIONS.find((a) => a.value === kind)
  return entry ? t(entry.hintKey) : ''
}

function actionSummary(t: TFunction, action: CategoryAction): string {
  const entry = CATEGORY_ACTIONS.find((a) => a.value === action.kind)
  const base = entry ? t(entry.labelKey) : ''
  if (action.kind === 'moveToFolder')
    return action.folder ? t('categories.moveSummary', { folder: action.folder }) : base
  if (action.kind === 'runCommand')
    return action.command ? t('categories.runSummary', { command: action.command }) : base
  return base
}

export function SettingsCategoriesPage(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [settings, setSettings] = useState<UiSettings | null>(null)
  const [drafts, setDrafts] = useState<DraftCategory[]>([])
  const [allowUncategorized, setAllowUncategorized] = useState(true)
  const [uncategorized, setUncategorized] = useState<CategoryAction>({ kind: 'none' })
  const [uncategorizedCountMode, setUncategorizedCountMode] = useState<CategoryCountMode>(
    CATEGORY_COUNT_MODE_DEFAULT
  )
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedFlash, setSavedFlash] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  useEffect(() => {
    window.api.settings.get().then((current) => {
      setSettings(current)
      setDrafts(current.categories)
      setAllowUncategorized(current.allowUncategorized)
      setUncategorized(current.uncategorizedAction)
      setUncategorizedCountMode(current.uncategorizedCountMode)
    })
  }, [])

  function toggleExpanded(id: string): void {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function updateDraft(id: string, patch: Partial<DraftCategory>): void {
    setDrafts((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)))
  }

  function setActionKind(id: string, kind: CategoryActionKind): void {
    setDrafts((prev) =>
      prev.map((c) => (c.id === id ? { ...c, action: switchActionKind(c.action, kind) } : c))
    )
  }

  function setActionFolder(id: string, folder: string): void {
    setDrafts((prev) =>
      prev.map((c) => (c.id === id ? { ...c, action: { kind: 'moveToFolder', folder } } : c))
    )
  }

  function setActionCommand(id: string, command: string): void {
    setDrafts((prev) =>
      prev.map((c) => (c.id === id ? { ...c, action: { kind: 'runCommand', command } } : c))
    )
  }

  function addDraft(): void {
    const draft = newCategory()
    setDrafts((prev) => [...prev, draft])
    setExpanded((prev) => {
      const next = new Set(prev)
      next.add(draft.id)
      return next
    })
  }

  function removeDraft(id: string): void {
    setDrafts((prev) => prev.filter((c) => c.id !== id))
    setExpanded((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  const trimmed = useMemo<DraftCategory[]>(
    () =>
      drafts.map((c) => {
        const action: CategoryAction =
          c.action.kind === 'moveToFolder'
            ? { kind: 'moveToFolder', folder: c.action.folder.trim() }
            : c.action.kind === 'runCommand'
              ? { kind: 'runCommand', command: c.action.command.trim() }
              : c.action
        return {
          id: c.id,
          name: c.name.trim(),
          instructions: c.instructions.trim(),
          action,
          icon: c.icon,
          countMode: c.countMode
        }
      }),
    [drafts]
  )

  const trimmedUncategorized = useMemo<CategoryAction>(() => {
    if (uncategorized.kind === 'moveToFolder')
      return { kind: 'moveToFolder', folder: uncategorized.folder.trim() }
    if (uncategorized.kind === 'runCommand')
      return { kind: 'runCommand', command: uncategorized.command.trim() }
    return uncategorized
  }, [uncategorized])

  const hasEmptyName = trimmed.some((c) => c.name.length === 0)
  const hasMissingActionParam =
    trimmed.some((c) => actionParamMissing(c.action)) || actionParamMissing(trimmedUncategorized)
  const categoriesChanged = settings ? !sameList(trimmed, settings.categories) : false
  const allowUncategorizedChanged = settings
    ? allowUncategorized !== settings.allowUncategorized
    : false
  const uncategorizedChanged = settings
    ? !actionsEqual(trimmedUncategorized, settings.uncategorizedAction)
    : false
  const uncategorizedCountModeChanged = settings
    ? uncategorizedCountMode !== settings.uncategorizedCountMode
    : false
  const changed =
    categoriesChanged ||
    allowUncategorizedChanged ||
    uncategorizedChanged ||
    uncategorizedCountModeChanged
  const canSave = changed && !hasEmptyName && !hasMissingActionParam

  async function handleSave(): Promise<void> {
    if (!canSave) return
    setSaveState('loading')
    setSaveError(null)
    try {
      const next = await window.api.settings.setCategories(
        trimmed,
        trimmedUncategorized,
        allowUncategorized,
        uncategorizedCountMode
      )
      setSettings(next)
      setDrafts(next.categories)
      setAllowUncategorized(next.allowUncategorized)
      setUncategorized(next.uncategorizedAction)
      setUncategorizedCountMode(next.uncategorizedCountMode)
      setSaveState('idle')
      setSavedFlash(true)
      setTimeout(() => setSavedFlash(false), 1500)
    } catch (err) {
      setSaveError(errorMessage(err))
      setSaveState('error')
    }
  }

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-base font-semibold">{t('categories.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('categories.description')}</p>
      </div>

      <div className="space-y-4">
        {drafts.length === 0 && (
          <p className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            {t('categories.empty')}
          </p>
        )}

        {drafts.map((category, index) => {
          const isOpen = expanded.has(category.id) || category.name.trim().length === 0
          return (
            <div key={category.id} className="rounded-md border">
              <div className="flex items-center gap-2 p-2">
                <IconPicker
                  value={category.icon}
                  onChange={(name) => updateDraft(category.id, { icon: name })}
                  ariaLabel={t('categories.iconChange')}
                />
                <button
                  type="button"
                  onClick={() => toggleExpanded(category.id)}
                  aria-expanded={isOpen}
                  className="flex flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent/60"
                >
                  <span className="flex-1 truncate text-sm font-medium">
                    {category.name.trim() || (
                      <span className="text-muted-foreground italic">
                        {t('categories.untitled')}
                      </span>
                    )}
                  </span>
                  <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                    {actionSummary(t, category.action)}
                  </span>
                  <ChevronDownIcon
                    className={cn(
                      'size-4 shrink-0 text-muted-foreground transition-transform',
                      !isOpen && '-rotate-90'
                    )}
                  />
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => removeDraft(category.id)}
                  aria-label={t('categories.remove')}
                  className="text-muted-foreground hover:text-destructive"
                >
                  <Trash2Icon className="size-4" />
                </Button>
              </div>

              {isOpen && (
                <div className="space-y-4 border-t p-4">
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor={`cat-name-${category.id}`}>{t('categories.name')}</Label>
                      <Input
                        id={`cat-name-${category.id}`}
                        placeholder={t('categories.namePlaceholder')}
                        value={category.name}
                        onChange={(e) => updateDraft(category.id, { name: e.target.value })}
                        autoFocus={index === drafts.length - 1 && category.name === ''}
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor={`cat-action-${category.id}`}>
                        {t('categories.whenMatches')}
                      </Label>
                      <Select
                        value={category.action.kind}
                        onValueChange={(v) => setActionKind(category.id, v as CategoryActionKind)}
                      >
                        <SelectTrigger id={`cat-action-${category.id}`} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CATEGORY_ACTIONS.map((a) => (
                            <SelectItem key={a.value} value={a.value}>
                              {t(a.labelKey)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">
                        {actionHint(t, category.action.kind)}
                      </p>

                      {category.action.kind === 'moveToFolder' && (
                        <div className="space-y-1 pt-1">
                          <Label htmlFor={`cat-folder-${category.id}`} className="text-xs">
                            {t('categories.folderName')}
                          </Label>
                          <Input
                            id={`cat-folder-${category.id}`}
                            placeholder={t('categories.folderPlaceholder')}
                            value={category.action.folder}
                            onChange={(e) => setActionFolder(category.id, e.target.value)}
                          />
                        </div>
                      )}

                      {category.action.kind === 'runCommand' && (
                        <div className="space-y-1 pt-1">
                          <Label htmlFor={`cat-cmd-${category.id}`} className="text-xs">
                            {t('categories.command')}
                          </Label>
                          <Input
                            id={`cat-cmd-${category.id}`}
                            placeholder={t('categories.commandPlaceholder')}
                            value={category.action.command}
                            onChange={(e) => setActionCommand(category.id, e.target.value)}
                            spellCheck={false}
                            autoComplete="off"
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor={`cat-instr-${category.id}`}>
                      {t('categories.instructions')}
                    </Label>
                    <AutoTextarea
                      id={`cat-instr-${category.id}`}
                      placeholder={t('categories.instructionsPlaceholder')}
                      value={category.instructions}
                      onChange={(e) => updateDraft(category.id, { instructions: e.target.value })}
                      rows={3}
                      className="resize-none overflow-hidden"
                    />
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor={`cat-count-${category.id}`}>
                        {t('categories.badgeShows')}
                      </Label>
                      <Select
                        value={category.countMode}
                        onValueChange={(v) =>
                          updateDraft(category.id, { countMode: v as CategoryCountMode })
                        }
                      >
                        <SelectTrigger id={`cat-count-${category.id}`} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CATEGORY_COUNT_MODES.map((m) => (
                            <SelectItem key={m.value} value={m.value}>
                              {t(m.labelKey)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">
                        {(() => {
                          const mode = CATEGORY_COUNT_MODES.find(
                            (m) => m.value === category.countMode
                          )
                          return mode ? t(mode.hintKey) : null
                        })()}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )
        })}

        <Button type="button" variant="outline" onClick={addDraft}>
          <PlusIcon />
          {t('categories.add')}
        </Button>
      </div>

      <div className="space-y-3 rounded-md border p-4">
        <div>
          <h3 className="text-sm font-semibold">{t('categories.fallbackTitle')}</h3>
          <p className="text-xs text-muted-foreground">{t('categories.fallbackDescription')}</p>
        </div>

        <Label htmlFor="allow-uncategorized" className="flex cursor-pointer items-start gap-3">
          <input
            id="allow-uncategorized"
            type="checkbox"
            checked={allowUncategorized}
            onChange={(e) => setAllowUncategorized(e.target.checked)}
            className="mt-0.5 size-4 rounded border-input"
          />
          <span className="space-y-0.5">
            <span className="block text-sm font-medium">{t('categories.allowNone')}</span>
            <span className="block text-xs font-normal text-muted-foreground">
              {t('categories.allowNoneHint')}
            </span>
          </span>
        </Label>

        <div className="space-y-2">
          <Label htmlFor="uncategorized-action">{t('categories.actionLabel')}</Label>
          <Select
            value={uncategorized.kind}
            onValueChange={(v) =>
              setUncategorized((prev) => switchActionKind(prev, v as CategoryActionKind))
            }
          >
            <SelectTrigger id="uncategorized-action" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CATEGORY_ACTIONS.map((a) => (
                <SelectItem key={a.value} value={a.value}>
                  {t(a.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{actionHint(t, uncategorized.kind)}</p>

          {uncategorized.kind === 'moveToFolder' && (
            <div className="space-y-1 pt-1">
              <Label htmlFor="uncategorized-folder" className="text-xs">
                {t('categories.folderName')}
              </Label>
              <Input
                id="uncategorized-folder"
                placeholder={t('categories.unsortedPlaceholder')}
                value={uncategorized.folder}
                onChange={(e) => setUncategorized({ kind: 'moveToFolder', folder: e.target.value })}
              />
            </div>
          )}

          {uncategorized.kind === 'runCommand' && (
            <div className="space-y-1 pt-1">
              <Label htmlFor="uncategorized-cmd" className="text-xs">
                {t('categories.command')}
              </Label>
              <Input
                id="uncategorized-cmd"
                placeholder={t('categories.commandPlaceholder')}
                value={uncategorized.command}
                onChange={(e) => setUncategorized({ kind: 'runCommand', command: e.target.value })}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="uncategorized-count">{t('categories.badgeShows')}</Label>
          <Select
            value={uncategorizedCountMode}
            onValueChange={(v) => setUncategorizedCountMode(v as CategoryCountMode)}
          >
            <SelectTrigger id="uncategorized-count" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CATEGORY_COUNT_MODES.map((m) => (
                <SelectItem key={m.value} value={m.value}>
                  {t(m.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {(() => {
              const mode = CATEGORY_COUNT_MODES.find((m) => m.value === uncategorizedCountMode)
              return mode ? t(mode.hintKey) : null
            })()}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3 pt-2">
        <Button onClick={handleSave} disabled={!canSave || saveState === 'loading'}>
          {saveState === 'loading' && <Loader2Icon className="animate-spin" />}
          {t('common.save')}
        </Button>
        {hasEmptyName && (
          <span className="text-xs text-destructive">{t('categories.nameRequired')}</span>
        )}
        {!hasEmptyName && hasMissingActionParam && (
          <span className="text-xs text-destructive">{t('categories.paramRequired')}</span>
        )}
        {savedFlash && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <CheckIcon className="size-3.5" />
            {t('common.saved')}
          </span>
        )}
        {saveError && <span className="text-xs text-destructive">{saveError}</span>}
      </div>
    </section>
  )
}
