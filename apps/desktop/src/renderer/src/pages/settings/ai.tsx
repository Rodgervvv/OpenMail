import {
  AI_API_CONFIG_DEFAULT,
  AI_API_PROTOCOLS,
  AI_AUTH_MODES,
  AI_FEATURES_DEFAULT,
  AI_REPLY_PREFERENCES_DEFAULT,
  type AiApiConfig,
  type AiApiProtocol,
  type AiAuthMode,
  type AiFeatureToggles,
  type AiModel,
  type AiReplyPreferences,
  type AiUsageSummary,
  aiConfigRequiresKey,
  SUMMARY_LANGUAGES,
  type SummaryLanguage,
  type UiSettings
} from '@shared/settings'
import {
  AlertCircleIcon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  Loader2Icon,
  SparklesIcon,
  Trash2Icon
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList
} from '@/components/ui/command'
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
import { useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'
import { cn } from '@/lib/utils'

type LoadState = 'idle' | 'loading' | 'error'

type FormState = AiApiConfig

function defaultsFor(protocol: AiApiProtocol): AiApiConfig {
  const spec = AI_API_PROTOCOLS.find((p) => p.value === protocol) ?? AI_API_PROTOCOLS[0]
  return {
    protocol,
    baseUrl: spec.defaultBaseUrl,
    model: '',
    authMode: 'bearer',
    extraHeaders: ''
  }
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(url.trim())
}

export function SettingsAiPage(): React.JSX.Element {
  const { t, errorMessage } = useI18n()

  const [settings, setSettings] = useState<UiSettings | null>(null)
  const [form, setForm] = useState<FormState>(AI_API_CONFIG_DEFAULT)
  const [dirty, setDirty] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [removeKey, setRemoveKey] = useState(false)

  const [models, setModels] = useState<AiModel[]>([])
  const [modelsState, setModelsState] = useState<LoadState>('idle')
  const [modelsHint, setModelsHint] = useState<string | null>(null)
  const [modelsOpen, setModelsOpen] = useState(false)

  const [testState, setTestState] = useState<LoadState>('idle')
  const [testResult, setTestResult] = useState<'ok' | 'error' | null>(null)
  const [testMessage, setTestMessage] = useState<string | null>(null)

  const [saveState, setSaveState] = useState<LoadState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedFlash, setSavedFlash] = useState(false)
  const [masterSaving, setMasterSaving] = useState(false)
  const [masterError, setMasterError] = useState<string | null>(null)

  const [replyPrefs, setReplyPrefs] = useState<AiReplyPreferences>(AI_REPLY_PREFERENCES_DEFAULT)
  const [prefsSaveState, setPrefsSaveState] = useState<LoadState>('idle')
  const [prefsSavedFlash, setPrefsSavedFlash] = useState(false)
  const [prefsError, setPrefsError] = useState<string | null>(null)
  const [aiFeatures, setAiFeatures] = useState<AiFeatureToggles>(AI_FEATURES_DEFAULT)
  const [usage, setUsage] = useState<AiUsageSummary | null>(null)
  const [usageState, setUsageState] = useState<LoadState>('idle')

  useEffect(() => {
    window.api.settings.get().then((current) => {
      setSettings(current)
      setForm(current.aiApi ?? AI_API_CONFIG_DEFAULT)
      setReplyPrefs(current.aiReplyPreferences ?? AI_REPLY_PREFERENCES_DEFAULT)
      setAiFeatures(current.aiFeatures ?? AI_FEATURES_DEFAULT)
    })
    window.api.settings.getAiUsage().then(setUsage)
  }, [])

  const hasStoredKey = Boolean(settings?.hasKey) && !removeKey
  const aiEnabled = settings?.aiEnabled ?? false
  // `authMode` only exists for OpenAI-compatible servers; the native protocols
  // always need their own key, whatever the mode selector says.
  const needsKey = aiConfigRequiresKey(form)

  const baseUrlValid = isHttpUrl(form.baseUrl)
  const canSubmit =
    baseUrlValid &&
    form.model.trim().length > 0 &&
    (!needsKey || hasStoredKey || apiKey.trim().length > 0)

  const protocolSpec =
    AI_API_PROTOCOLS.find((p) => p.value === form.protocol) ?? AI_API_PROTOCOLS[0]

  function patchForm(patch: Partial<FormState>): void {
    setDirty(true)
    setTestResult(null)
    setTestMessage(null)
    setForm((prev) => ({ ...prev, ...patch }))
  }

  function changeProtocol(protocol: AiApiProtocol): void {
    if (protocol === form.protocol) return
    const next = AI_API_PROTOCOLS.find((p) => p.value === protocol) ?? AI_API_PROTOCOLS[0]
    // Switching the wire format must not overwrite what the user already
    // typed: Base URL, auth mode, key, headers and model all stay untouched.
    // Only an empty URL is seeded with the new protocol's default.
    patchForm({
      protocol,
      baseUrl: form.baseUrl.trim() ? form.baseUrl : next.defaultBaseUrl
    })
  }

  /** Everything main needs to talk to the endpoint (key optional). */
  function credentials() {
    return {
      ...form,
      baseUrl: form.baseUrl.trim(),
      model: form.model.trim(),
      extraHeaders: form.extraHeaders.trim(),
      apiKey: removeKey ? undefined : apiKey.trim() || undefined,
      clearKey: removeKey
    }
  }

  async function handleTest(): Promise<void> {
    if (!aiEnabled) return
    setTestState('loading')
    setTestResult(null)
    setTestMessage(null)
    try {
      const result = await window.api.settings.testAiApi(credentials())
      setTestResult(result.ok ? 'ok' : 'error')
      setTestMessage(
        result.ok
          ? t('ai.testOk', { ms: result.latencyMs })
          : `${t('ai.testFailedBadge')}${result.status ? ` (${result.status})` : ''}: ${result.error ?? ''}`
      )
      setTestState('idle')
    } catch (err) {
      setTestResult('error')
      setTestMessage(errorMessage(err))
      setTestState('error')
    }
  }

  async function handleLoadModels(): Promise<void> {
    if (!aiEnabled) return
    setModelsState('loading')
    setModelsHint(null)
    try {
      const list = await window.api.settings.listModels(form, apiKey.trim() || undefined)
      setModels(list)
      setModelsState('idle')
      setModelsHint(
        list.length > 0 ? t('ai.modelsLoaded', { count: list.length }) : t('ai.modelsUnavailable')
      )
      if (list.length > 0) setModelsOpen(true)
    } catch (err) {
      setModels([])
      setModelsState('error')
      // Listing is optional for many endpoints — frame it as a hint, not a
      // hard error, and keep free-form model entry as the primary path.
      setModelsHint(`${t('ai.modelsUnavailable')} (${errorMessage(err)})`)
    }
  }

  async function handleSave(): Promise<void> {
    if (!canSubmit || !aiEnabled) return
    setSaveState('loading')
    setSaveError(null)
    try {
      const next = await window.api.settings.setAiApi(credentials())
      setSettings(next)
      setForm(next.aiApi ?? defaultsFor(form.protocol))
      setApiKey('')
      setRemoveKey(false)
      setDirty(false)
      setSaveState('idle')
      setTestResult(null)
      setTestMessage(null)
      setSavedFlash(true)
      setTimeout(() => setSavedFlash(false), 1500)
    } catch (err) {
      setSaveError(errorMessage(err))
      setSaveState('error')
    }
  }

  async function handleSaveReplyPrefs(): Promise<void> {
    if (!aiEnabled) return
    setPrefsSaveState('loading')
    setPrefsError(null)
    try {
      const next = await window.api.settings.setAiReplyPreferences(replyPrefs)
      setSettings(next)
      setReplyPrefs(next.aiReplyPreferences)
      setPrefsSaveState('idle')
      setPrefsSavedFlash(true)
      setTimeout(() => setPrefsSavedFlash(false), 1500)
    } catch (err) {
      setPrefsError(errorMessage(err))
      setPrefsSaveState('error')
    }
  }

  async function handleFeatureToggle(key: keyof AiFeatureToggles, value: boolean): Promise<void> {
    if (!aiEnabled) return
    try {
      const next = await window.api.settings.setAiFeatures({ ...aiFeatures, [key]: value })
      setSettings(next)
      setAiFeatures(next.aiFeatures)
    } catch (err) {
      notify.failed(errorMessage(err))
    }
  }

  async function handleResetUsage(): Promise<void> {
    if (!aiEnabled) return
    setUsageState('loading')
    try {
      setUsage(await window.api.settings.resetAiUsage())
      notify.completed(t('ai.usageReset'))
    } catch (err) {
      notify.failed(errorMessage(err))
    } finally {
      setUsageState('idle')
    }
  }

  async function handleSummaryLanguageChange(value: SummaryLanguage): Promise<void> {
    if (!aiEnabled) return
    const previous = settings?.summaryLanguage
    // Save inline — picking a language is a single-field change, no Save button
    // needed. Optimistically update local state so the dropdown feels instant.
    setSettings((prev) => (prev ? { ...prev, summaryLanguage: value } : prev))
    try {
      const next = await window.api.settings.setSummaryLanguage(value)
      setSettings(next)
    } catch (err) {
      if (previous) {
        setSettings((prev) => (prev ? { ...prev, summaryLanguage: previous } : prev))
      }
      notify.failed(errorMessage(err))
    }
  }

  async function handleMasterToggle(next: boolean): Promise<void> {
    if (!settings || masterSaving) return
    const previous = settings
    setMasterSaving(true)
    setMasterError(null)
    setModelsOpen(false)
    setSettings({ ...previous, aiEnabled: next })
    try {
      const saved = await window.api.settings.setAiEnabled(next)
      setSettings(saved)
    } catch (err) {
      setSettings(previous)
      setMasterError(errorMessage(err))
    } finally {
      setMasterSaving(false)
    }
  }

  const keyStatus = removeKey
    ? t('ai.noKeyStored')
    : settings?.hasKey
      ? t('ai.storedKeyOnFile')
      : t('ai.noKeyStored')

  const filteredModels = useMemo(() => {
    const q = form.model.trim().toLowerCase()
    if (!q) return models
    return models.filter((m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q))
  }, [models, form.model])

  return (
    <section className="space-y-8">
      <div
        className={cn(
          'rounded-2xl border px-5 py-4 transition-colors duration-200',
          aiEnabled ? 'border-primary/25 bg-primary/[0.06]' : 'bg-muted/40'
        )}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span
              aria-hidden="true"
              className={cn(
                'grid size-9 shrink-0 place-items-center rounded-xl transition-colors',
                aiEnabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
              )}
            >
              <SparklesIcon className="size-[18px]" />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold">{t('ai.masterTitle')}</span>
              <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                {t(aiEnabled ? 'ai.masterOnHint' : 'ai.masterOffHint')}
              </span>
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={aiEnabled}
            aria-label={t('ai.masterSwitch')}
            disabled={!settings || masterSaving}
            onClick={() => void handleMasterToggle(!aiEnabled)}
            className={cn(
              'relative mt-1 h-[26px] w-11 shrink-0 rounded-full transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none disabled:opacity-60',
              aiEnabled ? 'bg-primary' : 'bg-muted-foreground/45'
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'absolute top-0.5 left-0.5 size-[22px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/25%)] transition-transform duration-200 ease-out',
                aiEnabled ? 'translate-x-[18px]' : 'translate-x-0'
              )}
            />
          </button>
        </div>
        {masterError && <p className="mt-2.5 text-xs text-destructive">{masterError}</p>}
      </div>

      <div>
        <h2 className="text-base font-semibold">{t('ai.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('ai.description')}</p>
      </div>

      <fieldset
        disabled={!aiEnabled}
        aria-disabled={!aiEnabled}
        className={cn(
          'm-0 min-w-0 space-y-8 border-0 p-0 transition-opacity duration-200',
          !aiEnabled && 'opacity-45'
        )}
      >
        {/* Protocol — the wire format, not a vendor. Equal columns keep the
          group's right edge on the same line as every control below it. */}
        <div className="space-y-2">
          <Label>{t('ai.protocol')}</Label>
          <div className="grid grid-cols-3 gap-2">
            {AI_API_PROTOCOLS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => changeProtocol(p.value)}
                className={cn(
                  'truncate rounded-md border px-3 py-1.5 text-sm transition-colors',
                  form.protocol === p.value
                    ? 'border-primary bg-primary/10 font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                )}
                aria-pressed={form.protocol === p.value}
              >
                {p.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t('ai.protocolHint')}</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="ai-base-url">{t('ai.baseUrl')}</Label>
          <Input
            id="ai-base-url"
            autoComplete="off"
            spellCheck={false}
            placeholder={protocolSpec.baseUrlPlaceholder}
            value={form.baseUrl}
            onChange={(e) => patchForm({ baseUrl: e.target.value })}
          />
          {!baseUrlValid && form.baseUrl.length > 0 ? (
            <p className="text-xs text-destructive">{t('ai.baseUrlInvalid')}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('ai.baseUrlHint', { url: protocolSpec.baseUrlPlaceholder })}
            </p>
          )}
        </div>

        {form.protocol === 'openai-compatible' && (
          <div className="space-y-2">
            <Label htmlFor="ai-auth-mode">{t('ai.authMode')}</Label>
            <Select
              value={form.authMode}
              onValueChange={(v) => patchForm({ authMode: v as AiAuthMode })}
            >
              <SelectTrigger id="ai-auth-mode" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AI_AUTH_MODES.map((mode) => (
                  <SelectItem key={mode.value} value={mode.value}>
                    {t(mode.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t(
                AI_AUTH_MODES.find((m) => m.value === form.authMode)?.hintKey ?? 'ai.authBearerHint'
              )}
            </p>
          </div>
        )}

        {needsKey && (
          <div className="space-y-2">
            <Label htmlFor="ai-api-key">{t('ai.apiKey')}</Label>
            <div className="relative">
              <Input
                id="ai-api-key"
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                className={cn('pr-11', (settings?.hasKey || removeKey) && 'pr-20')}
                placeholder={
                  settings?.hasKey && !removeKey ? t('ai.storedKeyPlaceholder') : t('ai.pasteKey')
                }
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value)
                  if (e.target.value) setRemoveKey(false)
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-1/2 right-1.5 -translate-y-1/2"
                aria-label={showKey ? t('ai.hideKey') : t('ai.showKey')}
                onClick={() => setShowKey((v) => !v)}
              >
                {showKey ? <EyeOffIcon /> : <EyeIcon />}
              </Button>
              {(settings?.hasKey || removeKey) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="absolute top-1/2 right-10 -translate-y-1/2"
                  aria-label={t('ai.clearKey')}
                  onClick={() => {
                    setRemoveKey(true)
                    setApiKey('')
                  }}
                  disabled={removeKey}
                >
                  <Trash2Icon />
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {keyStatus}
              {settings?.hasKey && apiKey.length === 0 && !removeKey
                ? ` ${t('ai.keepKeyHint')}`
                : ''}
            </p>
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="ai-extra-headers">{t('ai.extraHeaders')}</Label>
          <Textarea
            id="ai-extra-headers"
            rows={3}
            spellCheck={false}
            placeholder={'HTTP-Referer: https://example.com\nX-Title: OpenMail'}
            value={form.extraHeaders}
            onChange={(e) => patchForm({ extraHeaders: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">{t('ai.extraHeadersHint')}</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="ai-model">{t('ai.model')}</Label>
          <Popover
            open={modelsOpen}
            onOpenChange={(open) => setModelsOpen(open && models.length > 0)}
          >
            <PopoverTrigger asChild>
              <div>
                <Input
                  id="ai-model"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={protocolSpec.modelPlaceholder}
                  value={form.model}
                  onChange={(e) => {
                    patchForm({ model: e.target.value })
                    if (models.length > 0) setModelsOpen(true)
                  }}
                  disabled={modelsState === 'loading'}
                />
              </div>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={4}
              className="w-(--radix-popover-trigger-width) p-0"
              onOpenAutoFocus={(e) => e.preventDefault()}
            >
              <Command shouldFilter={false}>
                <CommandList className="max-h-64">
                  <CommandEmpty>{t('ai.noModelMatches')}</CommandEmpty>
                  <CommandGroup>
                    {filteredModels.map((m) => (
                      <CommandItem
                        key={m.id}
                        value={m.id}
                        onMouseDown={(e) => e.preventDefault()}
                        onSelect={() => {
                          patchForm({ model: m.id })
                          setModelsOpen(false)
                        }}
                        className={cn(m.id === form.model && 'bg-accent text-accent-foreground')}
                      >
                        <span className="truncate text-sm">{m.id}</span>
                        {m.label !== m.id && (
                          <span className="ml-2 truncate text-xs text-muted-foreground">
                            {m.label}
                          </span>
                        )}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
          {modelsHint && <p className="text-xs text-muted-foreground">{modelsHint}</p>}
          {!modelsHint && <p className="text-xs text-muted-foreground">{t('ai.modelHint')}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button
            onClick={handleSave}
            disabled={!canSubmit || saveState === 'loading' || testState === 'loading'}
          >
            {saveState === 'loading' && <Loader2Icon className="animate-spin" />}
            {t('common.save')}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={handleTest}
            disabled={!canSubmit || testState === 'loading' || saveState === 'loading'}
          >
            {testState === 'loading' && <Loader2Icon className="animate-spin" />}
            {testState === 'loading' ? t('ai.testing') : t('ai.testConnection')}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={handleLoadModels}
            disabled={modelsState === 'loading' || !baseUrlValid}
          >
            {modelsState === 'loading' && <Loader2Icon className="motion-safe:animate-spin" />}
            {models.length > 0 ? t('ai.refreshModels') : t('ai.loadModels')}
          </Button>
          {savedFlash && (
            <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
              <CheckIcon className="size-3.5" />
              {t('common.saved')}
            </span>
          )}
          {testResult === 'ok' && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <CheckIcon className="size-3.5" />
              {testMessage ?? t('ai.testOk', { ms: 0 })}
            </span>
          )}
          {testResult === 'error' && (
            <span className="flex items-center gap-1 text-xs text-destructive">
              <AlertCircleIcon className="size-3.5" />
              {testMessage}
            </span>
          )}
          {saveError && <span className="text-xs text-destructive">{saveError}</span>}
        </div>

        {dirty && (
          <p className="-mt-4 text-xs text-muted-foreground">{t('common.unsavedChanges')}</p>
        )}

        <div className="space-y-4 border-t pt-6">
          <div>
            <h3 className="text-sm font-semibold">{t('ai.features')}</h3>
            <p className="text-sm text-muted-foreground">{t('ai.featuresDescription')}</p>
          </div>
          {(
            [
              ['categorize', 'ai.featureCategorize', 'ai.featureCategorizeHint'],
              ['summarize', 'ai.featureSummarize', 'ai.featureSummarizeHint'],
              ['draftReplies', 'ai.featureDraftReplies', 'ai.featureDraftRepliesHint'],
              ['digest', 'ai.featureDigest', 'ai.featureDigestHint'],
              ['threadSummary', 'ai.featureThreadSummary', 'ai.featureThreadSummaryHint'],
              ['rewrite', 'ai.featureRewrite', 'ai.featureRewriteHint']
            ] as const
          ).map(([key, labelKey, hintKey]) => (
            <Label
              key={key}
              htmlFor={`ai-feature-${key}`}
              className="flex cursor-pointer items-start gap-3"
            >
              <input
                id={`ai-feature-${key}`}
                type="checkbox"
                checked={aiFeatures[key]}
                onChange={(e) => handleFeatureToggle(key, e.target.checked)}
                className="mt-0.5 size-4 rounded border-input"
              />
              <span className="space-y-0.5">
                <span className="block text-sm font-medium">{t(labelKey)}</span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {t(hintKey)}
                </span>
              </span>
            </Label>
          ))}
        </div>

        <div className="space-y-4 border-t pt-6">
          <div>
            <h3 className="text-sm font-semibold">{t('ai.usage')}</h3>
            <p className="text-sm text-muted-foreground">{t('ai.usageDescription')}</p>
          </div>
          {!usage || usage.total.calls === 0 ? (
            <p className="text-sm text-muted-foreground">{t('ai.usageEmpty')}</p>
          ) : (
            <div className="space-y-1 rounded-lg bg-muted px-4 py-3 text-sm">
              <p className="font-medium">{t('ai.usageCalls', { count: usage.total.calls })}</p>
              <p className="text-muted-foreground">
                {t('ai.usageTokens', {
                  input: usage.total.inputTokens,
                  output: usage.total.outputTokens
                })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('ai.usageByKind', {
                  categorize: usage.byKind.categorize.calls,
                  draft: usage.byKind.draft.calls,
                  digest: usage.byKind.digest.calls,
                  thread: usage.byKind.thread.calls,
                  rewrite: usage.byKind.rewrite.calls,
                  test: usage.byKind.test.calls
                })}
              </p>
              {usage.sinceMs && (
                <p className="text-xs text-muted-foreground">
                  {t('ai.usageSince', {
                    date: new Date(usage.sinceMs).toLocaleDateString()
                  })}
                </p>
              )}
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleResetUsage}
            disabled={usageState === 'loading' || !usage || usage.total.calls === 0}
          >
            {t('ai.resetUsage')}
          </Button>
        </div>

        <div className="space-y-4 border-t pt-6">
          <div>
            <h3 className="text-sm font-semibold">{t('ai.replyInstructions')}</h3>
            <p className="text-sm text-muted-foreground">{t('ai.replyInstructionsDescription')}</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="reply-instructions" className="sr-only">
              {t('ai.customInstructions')}
            </Label>
            <Textarea
              id="reply-instructions"
              placeholder={t('ai.replyInstructionsPlaceholder')}
              value={replyPrefs.instructions}
              onChange={(e) => setReplyPrefs((p) => ({ ...p, instructions: e.target.value }))}
              disabled={prefsSaveState === 'loading' || !aiEnabled}
              rows={8}
            />
          </div>

          <div className="flex items-center gap-3">
            <Button
              onClick={handleSaveReplyPrefs}
              disabled={prefsSaveState === 'loading' || !aiEnabled}
            >
              {prefsSaveState === 'loading' && <Loader2Icon className="animate-spin" />}
              {t('ai.saveInstructions')}
            </Button>
            {prefsSavedFlash && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <CheckIcon className="size-3.5" />
                {t('common.saved')}
              </span>
            )}
            {prefsError && <span className="text-xs text-destructive">{prefsError}</span>}
          </div>
        </div>

        <div className="space-y-2 border-t pt-6">
          <div>
            <h3 className="text-sm font-semibold">{t('ai.summaryLanguage')}</h3>
            <p className="text-sm text-muted-foreground">{t('ai.summaryLanguageDescription')}</p>
          </div>
          <Select
            value={settings?.summaryLanguage ?? 'auto'}
            onValueChange={(v) => handleSummaryLanguageChange(v as SummaryLanguage)}
            disabled={!settings || !aiEnabled}
          >
            <SelectTrigger id="summaryLanguage" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SUMMARY_LANGUAGES.map((l) => (
                <SelectItem key={l.value} value={l.value}>
                  {t(l.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </fieldset>
    </section>
  )
}
