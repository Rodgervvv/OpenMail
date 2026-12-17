import {
  type Account,
  type AccountDraft,
  detectProviderByEmail,
  FETCH_WINDOW_DEFAULT,
  FETCH_WINDOWS,
  type FetchWindow,
  IMAP_PROVIDERS,
  type ImapProvider,
  isAiUsable,
  MAIL_ENCRYPTIONS,
  MAIL_PROVIDER_GROUPS,
  MAIL_SERVER_DEFAULT,
  MAIL_SERVER_PORTS,
  type MailEncryption,
  type MailServerConfig,
  providerEntry
} from '@shared/settings'
import { ExternalLinkIcon, Loader2Icon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useAccountSetup } from '@/hooks/use-account-setup'
import { useI18n } from '@/lib/i18n'

type Props = {
  trigger: React.ReactNode
  onAdded: (account: Account, fetchWindow: FetchWindow) => void
  /** Called when the user closes the post-add confirmation. */
  onDone?: () => void
}

const DEFAULT_PROVIDER: ImapProvider = 'gmail'
const CUSTOM_PROVIDER: ImapProvider = 'custom'

export function AddAccountDialog({ trigger, onAdded, onDone }: Props): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [open, setOpen] = useState(false)
  const [provider, setProvider] = useState<ImapProvider>(DEFAULT_PROVIDER)
  const [fetchWindow, setFetchWindow] = useState<FetchWindow>(FETCH_WINDOW_DEFAULT)
  /** The account just created — swaps the form for a "mail is on its way" note. */
  const [added, setAdded] = useState<Account | null>(null)
  const [email, setEmail] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [imap, setImap] = useState<MailServerConfig>(() => ({
    ...(providerEntry(DEFAULT_PROVIDER).imap ?? MAIL_SERVER_DEFAULT.imap)
  }))
  const [smtp, setSmtp] = useState<MailServerConfig>(() => ({
    ...(providerEntry(DEFAULT_PROVIDER).smtp ?? MAIL_SERVER_DEFAULT.smtp)
  }))
  const { pendingLabel, run } = useAccountSetup()
  const submitting = pendingLabel !== null
  const [error, setError] = useState<string | null>(null)
  /** Whether an AI endpoint is ready, so the opt-in is meaningful. */
  const [aiReady, setAiReady] = useState(false)
  /** One-shot choice: analyze the initial import immediately after adding. */
  const [analyzeOnAdd, setAnalyzeOnAdd] = useState(false)
  /** The user picked a provider by hand — stop overriding it from the address. */
  const [providerChosen, setProviderChosen] = useState(false)

  // Reset the form whenever the dialog closes.
  useEffect(() => {
    if (open) return
    setProvider(DEFAULT_PROVIDER)
    setFetchWindow(FETCH_WINDOW_DEFAULT)
    setEmail('')
    setUsername('')
    setPassword('')
    setImap({ ...(providerEntry(DEFAULT_PROVIDER).imap ?? MAIL_SERVER_DEFAULT.imap) })
    setSmtp({ ...(providerEntry(DEFAULT_PROVIDER).smtp ?? MAIL_SERVER_DEFAULT.smtp) })
    setAdded(null)
    setError(null)
    setAiReady(false)
    setAnalyzeOnAdd(false)
    setProviderChosen(false)
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    window.api.settings
      .get()
      .then((s) => {
        if (cancelled) return
        setAiReady(isAiUsable(s))
      })
      .catch(() => {
        if (!cancelled) setAiReady(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  const providerMeta = useMemo(() => providerEntry(provider), [provider])
  const isCustom = provider === CUSTOM_PROVIDER
  const international = IMAP_PROVIDERS.filter((p) => p.group === 'international')
  const china = IMAP_PROVIDERS.filter((p) => p.group === 'china')

  /** Copy a provider's presets into the form. */
  function applyProvider(value: ImapProvider): void {
    setProvider(value)
    const entry = providerEntry(value)
    if (entry.imap) setImap({ ...entry.imap })
    if (entry.smtp) setSmtp({ ...entry.smtp })
  }

  function handleProviderChange(value: string): void {
    setProviderChosen(true)
    applyProvider(value as ImapProvider)
  }

  /**
   * Fill in the provider as soon as the typed address matches a known domain.
   * A hand-picked provider wins over autodetection, except when the user is on
   * Custom — then a recognizable domain still offers its presets.
   */
  function handleEmailChange(value: string): void {
    setEmail(value)
    const detected = detectProviderByEmail(value)
    if (!detected || detected.value === provider) return
    if (providerChosen && !isCustom) return
    applyProvider(detected.value)
    setProviderChosen(false)
  }

  /**
   * Changing encryption moves the port to that mode's usual port, but only
   * when it currently holds the usual port of the old mode — a hand-typed
   * port survives.
   */
  function handleEncryptionChange(
    kind: 'imap' | 'smtp',
    next: MailEncryption,
    current: MailServerConfig,
    apply: (value: MailServerConfig) => void
  ): void {
    const usualPorts = MAIL_SERVER_PORTS[kind]
    const wasUsual = current.port === usualPorts[current.encryption]
    apply({ ...current, encryption: next, port: wasUsual ? usualPorts[next] : current.port })
  }

  function handlePortChange(
    current: MailServerConfig,
    apply: (value: MailServerConfig) => void,
    raw: string
  ): void {
    apply({ ...current, port: raw === '' ? 0 : Number(raw) })
  }

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  const serverValid = (server: MailServerConfig): boolean =>
    server.host.trim().length > 0 &&
    Number.isInteger(server.port) &&
    server.port > 0 &&
    server.port <= 65535
  const canSubmit = emailValid && password.length > 0 && serverValid(imap) && serverValid(smtp)

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!canSubmit || submitting) return
    setError(null)
    const draft: AccountDraft = {
      provider,
      email: email.trim(),
      username: username.trim(),
      password,
      imap: { ...imap, host: imap.host.trim() },
      smtp: { ...smtp, host: smtp.host.trim() },
      fetchWindow,
      analyzeOnAdd: aiReady && analyzeOnAdd
    }
    try {
      const account = await run((operationId) => window.api.accounts.add(draft, operationId))
      onAdded(account, fetchWindow)
      // Keep the dialog up with a short confirmation: the first sync runs in
      // the background and a large backfill may take a while.
      setAdded(account)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  function closeAdded(): void {
    setOpen(false)
    onDone?.()
  }

  function renderServerFields(
    kind: 'imap' | 'smtp',
    server: MailServerConfig,
    apply: (value: MailServerConfig) => void
  ): React.JSX.Element {
    return (
      <div className="grid grid-cols-[1fr_5rem_7.5rem] gap-2">
        <div className="space-y-2">
          <Label htmlFor={`account-${kind}-host`}>{t('accounts.host')}</Label>
          <Input
            id={`account-${kind}-host`}
            autoComplete="off"
            spellCheck={false}
            placeholder={kind === 'imap' ? 'imap.example.com' : 'smtp.example.com'}
            value={server.host}
            onChange={(e) => apply({ ...server, host: e.target.value })}
            disabled={submitting}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`account-${kind}-port`}>{t('accounts.port')}</Label>
          <Input
            id={`account-${kind}-port`}
            inputMode="numeric"
            pattern="\d*"
            value={server.port === 0 ? '' : server.port}
            onChange={(e) => handlePortChange(server, apply, e.target.value)}
            disabled={submitting}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`account-${kind}-encryption`}>{t('accounts.encryption')}</Label>
          <Select
            value={server.encryption}
            onValueChange={(v) => handleEncryptionChange(kind, v as MailEncryption, server, apply)}
            disabled={submitting}
          >
            <SelectTrigger id={`account-${kind}-encryption`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MAIL_ENCRYPTIONS.map((e) => (
                <SelectItem key={e.value} value={e.value}>
                  {t(e.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    )
  }

  const encryptionHint = MAIL_ENCRYPTIONS.find((e) => e.value === imap.encryption)
  const windowHint = FETCH_WINDOWS.find((w) => w.value === fetchWindow)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !submitting) setOpen(next)
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
        {added ? (
          <div className="space-y-5">
            <DialogHeader>
              <DialogTitle>{t('accounts.addedTitle')}</DialogTitle>
              <DialogDescription>
                {t('accounts.addedDescription', {
                  email: added.email,
                  window: t(windowHint?.labelKey ?? 'accounts.window7')
                })}
              </DialogDescription>
            </DialogHeader>
            <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              {t('accounts.addedHint')}
            </div>
            <DialogFooter>
              <Button type="button" onClick={closeAdded}>
                {t('common.close')}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            <DialogHeader>
              <DialogTitle>{t('accounts.addTitle')}</DialogTitle>
              <DialogDescription>{t('accounts.addDescription')}</DialogDescription>
            </DialogHeader>

            <div className="space-y-2">
              <Label htmlFor="account-provider">{t('accounts.provider')}</Label>
              <Select value={provider} onValueChange={handleProviderChange} disabled={submitting}>
                <SelectTrigger id="account-provider" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MAIL_PROVIDER_GROUPS.map((group) => (
                    <SelectGroup key={group.value}>
                      <SelectLabel>{t(group.labelKey)}</SelectLabel>
                      {(group.value === 'international' ? international : china).map((p) => (
                        <SelectItem key={p.value} value={p.value}>
                          {t(p.labelKey)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                  <SelectSeparator />
                  <SelectItem value={CUSTOM_PROVIDER}>
                    {t(providerEntry(CUSTOM_PROVIDER).labelKey)}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            {providerMeta.helpKey && (
              <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {t(providerMeta.helpKey)}
                {providerMeta.helpUrl && (
                  <>
                    {' '}
                    <a
                      href={providerMeta.helpUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2"
                    >
                      {t('accounts.openSettings')}
                      <ExternalLinkIcon className="size-3" />
                    </a>
                  </>
                )}
              </div>
            )}

            {!isCustom && emailValid && detectProviderByEmail(email)?.value === provider && (
              <p className="text-xs text-muted-foreground">
                {t('accounts.detected', { provider: t(providerMeta.labelKey) })}
              </p>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="account-email">{t('accounts.email')}</Label>
                <Input
                  id="account-email"
                  type="email"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t('accounts.emailPlaceholder')}
                  value={email}
                  onChange={(e) => handleEmailChange(e.target.value)}
                  disabled={submitting}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="account-password">{t('accounts.appPassword')}</Label>
                <Input
                  id="account-password"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t('accounts.appPasswordPlaceholder')}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                  required
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="account-username">{t('accounts.username')}</Label>
              <Input
                id="account-username"
                autoComplete="off"
                spellCheck={false}
                placeholder={t('accounts.usernamePlaceholder')}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={submitting}
              />
              <p className="text-xs text-muted-foreground">{t('accounts.usernameHint')}</p>
            </div>

            <div className="space-y-3 rounded-md border px-3 py-3">
              <div>
                <p className="text-sm font-medium">{t('accounts.manualConfig')}</p>
                <p className="text-xs text-muted-foreground">{t('accounts.manualConfigHint')}</p>
              </div>
              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                  {t('accounts.incoming')}
                </Label>
                {renderServerFields('imap', imap, setImap)}
              </div>
              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                  {t('accounts.outgoing')}
                </Label>
                {renderServerFields('smtp', smtp, setSmtp)}
              </div>
              {encryptionHint && (
                <p className="text-xs text-muted-foreground">{t(encryptionHint.hintKey)}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label>{t('accounts.fetchWindow')}</Label>
              <div className="flex gap-2">
                {FETCH_WINDOWS.map((window) => (
                  <Button
                    key={window.value}
                    type="button"
                    variant={fetchWindow === window.value ? 'secondary' : 'outline'}
                    size="sm"
                    aria-pressed={fetchWindow === window.value}
                    onClick={() => setFetchWindow(window.value)}
                    disabled={submitting}
                    className="flex-1"
                  >
                    {t(window.labelKey)}
                  </Button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {windowHint ? t(windowHint.hintKey) : null}
              </p>
            </div>

            <label className="flex items-start gap-3 rounded-md border px-3 py-3">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0 accent-primary"
                checked={analyzeOnAdd && aiReady}
                onChange={(event) => setAnalyzeOnAdd(event.target.checked)}
                disabled={!aiReady || submitting}
              />
              <span className="space-y-0.5">
                <span className="block text-sm font-medium">{t('accounts.analyzeOnAdd')}</span>
                <span className="block text-xs text-muted-foreground">
                  {t(aiReady ? 'accounts.analyzeOnAddHint' : 'accounts.analyzeOnAddUnavailable')}
                </span>
              </span>
            </label>

            <p className="text-xs text-muted-foreground">{t('accounts.testNote')}</p>

            {error && (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
              >
                {error}
              </div>
            )}

            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" disabled={submitting}>
                  {t('common.cancel')}
                </Button>
              </DialogClose>
              <span className="sr-only" role="status">
                {pendingLabel ? t(pendingLabel) : ''}
              </span>
              <Button type="submit" disabled={!canSubmit || submitting}>
                {submitting && <Loader2Icon className="motion-safe:animate-spin" />}
                {t(pendingLabel ?? 'accounts.addButton')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
