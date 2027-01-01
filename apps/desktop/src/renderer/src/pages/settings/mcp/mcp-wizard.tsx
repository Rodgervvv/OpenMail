import type {
  McpCapability,
  McpClientSecret,
  McpClientView,
  McpFolderScope,
  McpPermissionMode,
  McpPermissions,
  McpPreset
} from '@shared/mcp'
import { permissionsForPreset } from '@shared/mcp'
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  Settings2Icon,
  ShieldCheckIcon
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import {
  CAP_LABEL_KEYS,
  fmtDate,
  MODE_LABEL_KEYS,
  nativeSelectClass,
  PERMISSION_GROUPS,
  PRESET_DESC_KEYS,
  PRESET_LABEL_KEYS,
  PRESETS
} from './shared'

export type AccountOption = { id: string; email: string; label: string | null; provider: string }
export type FolderOption = { folder: string; name: string; path: string }

type WizardProps = {
  open: boolean
  editing: McpClientView | null
  accounts: AccountOption[]
  onClose: () => void
  onCreatedSecret: (secret: McpClientSecret) => void
  onSaved: () => void
}

export function ClientWizardDialog({
  open,
  editing,
  accounts,
  onClose,
  onCreatedSecret,
  onSaved
}: WizardProps): React.JSX.Element {
  const { t, errorMessage, language } = useI18n()
  const [name, setName] = useState('')
  const [preset, setPreset] = useState<McpPreset>('readonly')
  const [permissions, setPermissions] = useState<McpPermissions>(() =>
    permissionsForPreset('readonly')
  )
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([])
  const [foldersMode, setFoldersMode] = useState<Record<string, 'all' | 'specific'>>({})
  const [foldersSelected, setFoldersSelected] = useState<Record<string, string[]>>({})
  const [folderOptions, setFolderOptions] = useState<Record<string, FolderOption[]>>({})
  const [expiryChoice, setExpiryChoice] = useState<'7' | '30' | '90' | 'never' | 'custom'>('30')
  const [customDays, setCustomDays] = useState('60')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    if (editing) {
      setName(editing.name)
      setPreset(editing.preset)
      setPermissions({ ...editing.permissions })
      setSelectedAccounts([...editing.scope.accountIds])
      const mode: Record<string, 'all' | 'specific'> = {}
      const sel: Record<string, string[]> = {}
      for (const id of editing.scope.accountIds) {
        const f = editing.scope.folders[id]
        mode[id] = Array.isArray(f) ? 'specific' : 'all'
        sel[id] = Array.isArray(f) ? [...f] : []
      }
      setFoldersMode(mode)
      setFoldersSelected(sel)
      if (editing.expiresAt === null) setExpiryChoice('never')
      else {
        const days = Math.max(1, Math.round((editing.expiresAt - Date.now()) / 86_400_000))
        if (days === 7 || days === 30 || days === 90)
          setExpiryChoice(String(days) as '7' | '30' | '90')
        else {
          setExpiryChoice('custom')
          setCustomDays(String(days))
        }
      }
    } else {
      setName('')
      setPreset('readonly')
      setPermissions(permissionsForPreset('readonly'))
      setSelectedAccounts(accounts.map((a) => a.id))
      const mode: Record<string, 'all' | 'specific'> = {}
      const sel: Record<string, string[]> = {}
      for (const a of accounts) {
        mode[a.id] = 'all'
        sel[a.id] = []
      }
      setFoldersMode(mode)
      setFoldersSelected(sel)
      setExpiryChoice('30')
      setCustomDays('60')
    }
  }, [open, editing, accounts])

  // Lazily load folder options for selected accounts that currently use specific-folder mode.
  useEffect(() => {
    if (!open) return
    for (const accountId of selectedAccounts) {
      if (foldersMode[accountId] === 'specific' && !folderOptions[accountId]) {
        void window.api.mcp
          .listFolderOptions(accountId)
          .then((opts) => setFolderOptions((prev) => ({ ...prev, [accountId]: opts })))
          .catch(() => {})
      }
    }
  }, [open, selectedAccounts, foldersMode, folderOptions])

  function applyPreset(next: McpPreset): void {
    setPreset(next)
    setPermissions(permissionsForPreset(next))
  }

  function updatePermission(capability: McpCapability, mode: McpPermissionMode): void {
    // Any manual change means the permission set no longer matches the selected preset.
    setPreset('custom')
    setPermissions((prev) => ({ ...prev, [capability]: mode }))
  }

  function toggleAccount(id: string): void {
    setSelectedAccounts((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
    setFoldersMode((prev) => ({ ...prev, [id]: prev[id] ?? 'all' }))
  }

  async function setAccountFolderMode(accountId: string, mode: 'all' | 'specific'): Promise<void> {
    setFoldersMode((prev) => ({ ...prev, [accountId]: mode }))
    if (mode === 'specific' && !folderOptions[accountId]) {
      try {
        const opts = await window.api.mcp.listFolderOptions(accountId)
        setFolderOptions((prev) => ({ ...prev, [accountId]: opts }))
      } catch (error) {
        notify.failed(errorMessage(error))
      }
    }
  }

  function buildFolders(): Record<string, McpFolderScope> {
    const folders: Record<string, McpFolderScope> = {}
    for (const id of selectedAccounts) {
      folders[id] = foldersMode[id] === 'specific' ? (foldersSelected[id] ?? []) : '*'
    }
    return folders
  }

  function buildExpiryDays(): number | null {
    if (expiryChoice === 'never') return null
    if (expiryChoice === 'custom') {
      const n = Number(customDays)
      if (!Number.isFinite(n) || n < 1) throw new Error('Custom expiry days must be at least 1')
      return Math.min(Math.round(n), 365)
    }
    return Number(expiryChoice)
  }

  async function handleSubmit(): Promise<void> {
    setBusy(true)
    try {
      if (!name.trim()) throw new Error(t('mcp.wizard.nameLabel'))
      if (selectedAccounts.length === 0) throw new Error(t('mcp.wizard.accountsLabel'))
      const folders = buildFolders()
      if (editing) {
        let expiresAt = editing.expiresAt
        if (expiryChoice !== 'never') {
          const days = buildExpiryDays() ?? 30
          expiresAt = Date.now() + days * 86_400_000
        }
        await window.api.mcp.updateClient({
          id: editing.id,
          expectedRevision: editing.revision,
          name: name.trim(),
          preset,
          permissions,
          accountIds: selectedAccounts,
          folders,
          expiresAt
        })
        notify.completed(t('common.saved'))
        onSaved()
        onClose()
      } else {
        const days = buildExpiryDays()
        const secret = await window.api.mcp.createClient({
          name: name.trim(),
          preset,
          permissions,
          accountIds: selectedAccounts,
          folders,
          expiresInDays: days
        })
        onCreatedSecret(secret)
        onSaved()
        onClose()
      }
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {editing ? t('mcp.wizard.editTitle') : t('mcp.wizard.createTitle')}
          </DialogTitle>
          <DialogDescription>{t('mcp.wizard.permissionsHint')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor="mcp-client-name">{t('mcp.wizard.nameLabel')}</Label>
            <Input
              id="mcp-client-name"
              value={name}
              maxLength={80}
              placeholder={t('mcp.wizard.namePlaceholder')}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <section
            data-testid="mcp-wizard-accounts"
            aria-labelledby="mcp-client-accounts-heading"
            className="space-y-2 rounded-lg border p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="mcp-client-accounts-heading" className="text-sm font-medium">
                {t('mcp.wizard.accountsLabel')}
              </h3>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  const all = selectedAccounts.length === accounts.length
                  setSelectedAccounts(all ? [] : accounts.map((a) => a.id))
                  const nextMode = { ...foldersMode }
                  const nextSel = { ...foldersSelected }
                  for (const a of accounts) {
                    nextMode[a.id] = nextMode[a.id] ?? 'all'
                    nextSel[a.id] = nextSel[a.id] ?? []
                  }
                  setFoldersMode(nextMode)
                  setFoldersSelected(nextSel)
                }}
              >
                {t('mcp.wizard.selectAllAccounts')}
              </Button>
            </div>
            {accounts.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t('mcp.wizard.accountsLabel')}: 0</p>
            ) : (
              <div className="space-y-2">
                {accounts.map((account) => {
                  const checked = selectedAccounts.includes(account.id)
                  return (
                    <div key={account.id} className="rounded-md border bg-card/60 p-2.5">
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleAccount(account.id)}
                          className="size-4 accent-primary"
                        />
                        <span className="font-medium">{account.label || account.email}</span>
                        <span className="truncate text-xs text-muted-foreground">
                          {account.email}
                        </span>
                      </label>
                      {checked && (
                        <div className="mt-2 space-y-2 pl-6">
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              aria-label={t('mcp.wizard.foldersLabel', { account: account.email })}
                              value={foldersMode[account.id] ?? 'all'}
                              onChange={(e) =>
                                void setAccountFolderMode(
                                  account.id,
                                  e.target.value === 'specific' ? 'specific' : 'all'
                                )
                              }
                              className={nativeSelectClass}
                            >
                              <option value="all">{t('mcp.wizard.allFoldersOption')}</option>
                              <option value="specific">
                                {t('mcp.wizard.specificFoldersOption')}
                              </option>
                            </select>
                          </div>
                          {foldersMode[account.id] === 'specific' && (
                            <div className="flex flex-wrap gap-2">
                              {(
                                folderOptions[account.id] ?? [
                                  { folder: 'inbox', name: 'Inbox', path: 'INBOX' }
                                ]
                              ).map((opt) => {
                                const active = (foldersSelected[account.id] ?? []).includes(
                                  opt.folder
                                )
                                return (
                                  <label
                                    key={opt.folder}
                                    className="flex items-center gap-1.5 rounded border px-2 py-1 text-xs"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={active}
                                      className="accent-primary"
                                      onChange={() =>
                                        setFoldersSelected((prev) => {
                                          const cur = prev[account.id] ?? []
                                          return {
                                            ...prev,
                                            [account.id]: active
                                              ? cur.filter((x) => x !== opt.folder)
                                              : [...cur, opt.folder]
                                          }
                                        })
                                      }
                                    />
                                    <span>{opt.name}</span>
                                  </label>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
              {t('mcp.wizard.noAutoNewAccounts')}
            </p>
          </section>

          <section
            data-testid="mcp-wizard-permissions"
            data-current-preset={preset}
            aria-labelledby="mcp-client-preset-heading"
            className="space-y-4 rounded-lg border p-3"
          >
            <div className="space-y-2">
              <h3 id="mcp-client-preset-heading" className="text-sm font-medium">
                {t('mcp.wizard.presetLabel')}
              </h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {PRESETS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    data-preset={item}
                    aria-pressed={preset === item}
                    onClick={() => applyPreset(item)}
                    className={cn(
                      'rounded-lg border p-3 text-left transition-colors',
                      preset === item ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                    )}
                  >
                    <div className="text-sm font-medium">{t(PRESET_LABEL_KEYS[item])}</div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {t(PRESET_DESC_KEYS[item])}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2 border-t pt-4">
              <Label>{t('mcp.wizard.expiryLabel')}</Label>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={t('mcp.wizard.expiryLabel')}
                  value={expiryChoice}
                  onChange={(e) => setExpiryChoice(e.target.value as typeof expiryChoice)}
                  className={nativeSelectClass}
                >
                  <option value="7">{t('mcp.wizard.expiry7')}</option>
                  <option value="30">{t('mcp.wizard.expiry30')}</option>
                  <option value="90">{t('mcp.wizard.expiry90')}</option>
                  <option value="never">{t('mcp.wizard.expiryNever')}</option>
                  <option value="custom">{t('mcp.wizard.expiryCustom')}</option>
                </select>
                {expiryChoice === 'custom' && (
                  <Input
                    type="number"
                    min={1}
                    max={365}
                    value={customDays}
                    onChange={(e) => setCustomDays(e.target.value)}
                    className="h-8 w-24 text-xs"
                    aria-label={t('mcp.wizard.expiryCustom')}
                  />
                )}
              </div>
            </div>

            <div className="space-y-3 border-t pt-4">
              <Label>{t('mcp.wizard.permissionsLabel')}</Label>
              {PERMISSION_GROUPS.map((group) => (
                <div key={group.groupKey} className="rounded-lg border p-3">
                  <h4 className="mb-2 text-xs font-semibold text-muted-foreground">
                    {t(group.groupKey)}
                  </h4>
                  <div className="space-y-1.5">
                    {group.caps.map((cap: McpCapability) => (
                      <div
                        key={cap}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <span className="min-w-0 flex-1">{t(CAP_LABEL_KEYS[cap])}</span>
                        <select
                          aria-label={t(CAP_LABEL_KEYS[cap])}
                          value={permissions[cap]}
                          onChange={(e) =>
                            updatePermission(cap, e.target.value as McpPermissionMode)
                          }
                          className={cn(
                            nativeSelectClass,
                            'w-28',
                            permissions[cap] === 'deny' && 'text-muted-foreground',
                            permissions[cap] === 'allow' && 'text-primary'
                          )}
                        >
                          <option value="deny">{t(MODE_LABEL_KEYS.deny)}</option>
                          <option value="ask">{t(MODE_LABEL_KEYS.ask)}</option>
                          <option value="allow">{t(MODE_LABEL_KEYS.allow)}</option>
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="button" disabled={busy} onClick={() => void handleSubmit()}>
            {editing ? t('mcp.wizard.submitSave') : t('mcp.wizard.submitCreate')}
          </Button>
        </DialogFooter>
        {language ? null : null}
      </DialogContent>
    </Dialog>
  )
}

export function ClientSecretDialog({
  secret,
  onClose
}: {
  secret: McpClientSecret | null
  onClose: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [showToken, setShowToken] = useState(false)
  const [showConfigs, setShowConfigs] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)

  useEffect(() => {
    if (secret) {
      setShowToken(false)
      setShowConfigs(false)
      setCopied(null)
    }
  }, [secret])

  async function copyText(key: string, text: string): Promise<void> {
    await window.api.app.copyText(text)
    setCopied(key)
    setTimeout(() => setCopied((cur) => (cur === key ? null : cur)), 1500)
  }

  const agentPrompt = secret
    ? t('mcp.secret.agentPrompt', {
        client: secret.client.name,
        stdioConfig: secret.connection.stdioConfig,
        httpConfig: secret.connection.httpConfig
      })
    : ''
  const promptPreview =
    secret && !showToken
      ? agentPrompt.split(secret.token).join(`${secret.token.slice(0, 6)}${'•'.repeat(18)}`)
      : agentPrompt

  return (
    <Dialog
      open={Boolean(secret)}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('mcp.secret.title')}</DialogTitle>
          <DialogDescription>{t('mcp.secret.warning')}</DialogDescription>
        </DialogHeader>
        {secret && (
          <div className="min-w-0 space-y-4 text-xs">
            <div className="space-y-1.5" data-testid="mcp-secret-token-block">
              <Label>{t('mcp.secret.tokenLabel')}</Label>
              <div className="flex items-center gap-2">
                <code
                  data-testid="mcp-secret-token-value"
                  className="min-w-0 flex-1 break-all rounded border bg-muted/50 px-2 py-1.5 font-mono"
                >
                  {showToken ? secret.token : `${secret.token.slice(0, 6)}${'•'.repeat(24)}`}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setShowToken((v) => !v)}
                >
                  {showToken ? (
                    <EyeOffIcon className="size-3.5" />
                  ) : (
                    <EyeIcon className="size-3.5" />
                  )}
                  {showToken ? t('mcp.secret.hide') : t('mcp.secret.show')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copyText('token', secret.token)}
                >
                  {copied === 'token' ? (
                    <CheckIcon className="size-3.5" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                  {copied === 'token' ? t('mcp.secret.copied') : t('mcp.secret.copy')}
                </Button>
              </div>
            </div>

            <section
              data-testid="mcp-secret-agent-prompt"
              aria-labelledby="mcp-agent-prompt-title"
              className="min-w-0 space-y-2.5 rounded-lg border border-primary/25 bg-primary/[0.035] p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <BotIcon className="size-4 shrink-0 text-primary" />
                  <h3 id="mcp-agent-prompt-title" className="text-sm font-medium">
                    {t('mcp.secret.agentPromptTitle')}
                  </h3>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void copyText('prompt', agentPrompt)}
                >
                  {copied === 'prompt' ? (
                    <CheckIcon className="size-3.5" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                  {copied === 'prompt'
                    ? t('mcp.secret.agentPromptCopied')
                    : t('mcp.secret.agentPromptCopy')}
                </Button>
              </div>
              <p className="leading-relaxed text-muted-foreground">
                {t('mcp.secret.agentPromptHint')}
              </p>
              <pre
                data-testid="mcp-secret-agent-prompt-preview"
                className="max-h-48 overflow-auto rounded-md border bg-background/80 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all"
              >
                {promptPreview}
              </pre>
            </section>

            <div className="rounded-lg border bg-card/60">
              <button
                type="button"
                data-testid="mcp-secret-config-toggle"
                aria-expanded={showConfigs}
                aria-controls="mcp-secret-config-panels"
                onClick={() => setShowConfigs((value) => !value)}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-muted/40"
              >
                <span className="flex min-w-0 items-start gap-2">
                  <Settings2Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium">
                      {t('mcp.secret.configDetails')}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">
                      {t('mcp.secret.configDetailsHint')}
                    </span>
                  </span>
                </span>
                <ChevronDownIcon
                  className={cn(
                    'size-4 shrink-0 text-muted-foreground transition-transform',
                    showConfigs && 'rotate-180'
                  )}
                />
              </button>
              {showConfigs && (
                <div
                  id="mcp-secret-config-panels"
                  data-testid="mcp-secret-config-details"
                  className="space-y-3 border-t p-3"
                >
                  <ConfigBlock
                    testId="mcp-secret-config-stdio"
                    label={t('mcp.secret.stdioLabel')}
                    value={secret.connection.stdioConfig}
                    copyLabel={copied === 'stdio' ? t('mcp.secret.copied') : t('mcp.secret.copy')}
                    onCopy={() => void copyText('stdio', secret.connection.stdioConfig)}
                  />
                  <ConfigBlock
                    testId="mcp-secret-config-http"
                    label={t('mcp.secret.httpLabel')}
                    value={secret.connection.httpConfig}
                    copyLabel={copied === 'http' ? t('mcp.secret.copied') : t('mcp.secret.copy')}
                    onCopy={() => void copyText('http', secret.connection.httpConfig)}
                  />
                </div>
              )}
            </div>

            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 leading-relaxed">
              <p className="font-medium">{t('mcp.secret.pairingReminder')}</p>
              <p className="mt-1.5 text-muted-foreground">{t('mcp.service.noteLifecycle')}</p>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t('mcp.secret.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ConfigBlock({
  testId,
  label,
  value,
  copyLabel,
  onCopy
}: {
  testId: string
  label: string
  value: string
  copyLabel: string
  onCopy: () => void
}): React.JSX.Element {
  return (
    <div data-testid={testId} className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-xs">{label}</Label>
        <Button type="button" size="sm" variant="outline" onClick={onCopy}>
          <CopyIcon className="size-3.5" />
          {copyLabel}
        </Button>
      </div>
      <pre className="max-h-56 overflow-auto rounded-lg border bg-muted/40 p-2.5 text-[11px] leading-relaxed whitespace-pre-wrap break-all">
        {value}
      </pre>
    </div>
  )
}

export function ApproveClientDialog({
  client,
  accounts,
  onClose,
  onApproved
}: {
  client: McpClientView | null
  accounts: AccountOption[]
  onClose: () => void
  onApproved: () => void
}): React.JSX.Element {
  const { t, errorMessage, language } = useI18n()
  const [busy, setBusy] = useState(false)
  const neverLabel = t('common.never')

  async function confirm(): Promise<void> {
    if (!client) return
    setBusy(true)
    try {
      await window.api.mcp.approveClient(client.id)
      onApproved()
      onClose()
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={Boolean(client)}
      onOpenChange={(next) => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheckIcon className="size-5 text-primary" />
            {t('mcp.client.approveDialogTitle')}
          </DialogTitle>
          <DialogDescription>{client?.name}</DialogDescription>
        </DialogHeader>
        {client && (
          <div className="space-y-3 text-sm">
            <div className="space-y-1.5 rounded-lg border p-3">
              <p className="text-xs font-semibold text-muted-foreground">
                {t('mcp.client.summaryScope')}
              </p>
              <ul className="space-y-1 text-xs">
                {client.scope.accountIds.map((id) => {
                  const acc = accounts.find((a) => a.id === id)
                  const folders = client.scope.folders[id]
                  const folderText = Array.isArray(folders)
                    ? t('mcp.client.foldersCount', { count: folders.length })
                    : t('mcp.client.allFolders')
                  return (
                    <li key={id} className="break-words">
                      • {acc?.email ?? id} — {folderText}
                    </li>
                  )
                })}
                <li>
                  {t('mcp.wizard.expiryLabel')}:{' '}
                  {client.expiresAt === null
                    ? t('mcp.wizard.expiryNever')
                    : t('mcp.client.expiresAt', {
                        date: fmtDate(client.expiresAt, language, neverLabel)
                      })}
                </li>
              </ul>
            </div>
            <div className="rounded-lg border p-3">
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(client.permissions)
                  .filter(([, mode]) => mode !== 'deny')
                  .map(([cap, mode]) => (
                    <span
                      key={cap}
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[11px]',
                        mode === 'ask'
                          ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                          : 'bg-primary/10 text-primary'
                      )}
                    >
                      {t(CAP_LABEL_KEYS[cap as McpCapability])} ·{' '}
                      {t(MODE_LABEL_KEYS[mode as McpPermissionMode])}
                    </span>
                  ))}
              </div>
            </div>
            <p className="rounded-lg bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
              {t('mcp.client.cloudWarning')}
            </p>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="button" disabled={busy} onClick={() => void confirm()}>
            {t('mcp.client.approveConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
