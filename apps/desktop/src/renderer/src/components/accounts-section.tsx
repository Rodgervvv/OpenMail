import { type Account, FETCH_WINDOWS, IMAP_PROVIDERS } from '@shared/settings'
import {
  ChevronDownIcon,
  ChevronUpIcon,
  Loader2Icon,
  MailIcon,
  PlusIcon,
  Trash2Icon
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { AddAccountDialog } from '@/components/add-account-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAccountSetup } from '@/hooks/use-account-setup'
import { type TFunction, useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'

function providerLabel(t: TFunction, value: Account['provider']): string {
  const entry = IMAP_PROVIDERS.find((p) => p.value === value)
  return entry ? t(entry.labelKey) : value
}

function AccountRow({
  account,
  onChange,
  onRemove,
  onMoveUp,
  onMoveDown,
  canMoveUp,
  canMoveDown,
  removing
}: {
  account: Account
  onChange: (next: Account) => void
  onRemove: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  canMoveUp: boolean
  canMoveDown: boolean
  removing: boolean
}): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [label, setLabel] = useState<string>(account.label ?? '')
  const [saving, setSaving] = useState(false)

  // Keep local input in sync if the parent updates the account (e.g., after another save).
  useEffect(() => {
    setLabel(account.label ?? '')
  }, [account.label])

  async function commitLabel(): Promise<void> {
    const next = label.trim()
    const current = account.label ?? ''
    if (next === current || saving || removing) return
    setSaving(true)
    try {
      const updated = await window.api.accounts.setLabel(account.id, next.length > 0 ? next : null)
      onChange(updated)
    } catch (error) {
      setLabel(current)
      notify.failed(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="flex flex-col">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-6"
          onClick={onMoveUp}
          disabled={!canMoveUp}
          aria-label={t('accounts.moveUp', { email: account.email })}
        >
          <ChevronUpIcon />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-6"
          onClick={onMoveDown}
          disabled={!canMoveDown}
          aria-label={t('accounts.moveDown', { email: account.email })}
        >
          <ChevronDownIcon />
        </Button>
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <Input
          value={label}
          disabled={saving || removing}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={commitLabel}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              ;(e.target as HTMLInputElement).blur()
            }
          }}
          placeholder={account.email}
          className="h-7 px-2 text-sm font-medium"
          aria-label={t('accounts.labelFor', { email: account.email })}
        />
        <p className="truncate px-2 text-xs text-muted-foreground">
          {account.email} · {providerLabel(t, account.provider)} · {account.imap.host}:
          {account.imap.port}
          {account.fetchWindow
            ? ` · ${t('accounts.fetchWindowLabel', {
                window: t(
                  FETCH_WINDOWS.find((w) => w.value === account.fetchWindow)?.labelKey ??
                    'accounts.window7'
                )
              })}`
            : ''}
        </p>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onRemove}
        disabled={removing}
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
  /** The account just added, held until the dialog's confirmation is closed. */
  const [addedAccount, setAddedAccount] = useState<Account | null>(null)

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

  async function handleRemove(id: string): Promise<void> {
    if (removingId || reordering) return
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

  async function handleMove(index: number, delta: -1 | 1): Promise<void> {
    if (!accounts || reordering || removingId) return
    const target = index + delta
    if (target < 0 || target >= accounts.length) return
    const next = accounts.slice()
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    setAccounts(next)
    setReordering(true)
    try {
      const saved = await window.api.accounts.reorder(next.map((a) => a.id))
      setAccounts(saved)
    } catch (err) {
      // Revert on failure.
      setAccounts(accounts)
      notify.failed(errorMessage(err))
    } finally {
      setReordering(false)
    }
  }

  const inspect = search.get('inspect')
  const checkedAccount = accounts?.find((account) => account.id === inspect)

  return (
    <section className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold">{t('accounts.title')}</h2>
          <p className="text-sm text-muted-foreground">{t('accounts.subtitle')}</p>
        </div>
        <AddAccountDialog
          trigger={
            <Button size="sm">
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
        <ul className="divide-y rounded-md border">
          {accounts.map((account, index) => (
            <AccountRow
              key={account.id}
              account={account}
              onChange={handleUpdate}
              onRemove={() => handleRemove(account.id)}
              onMoveUp={() => handleMove(index, -1)}
              onMoveDown={() => handleMove(index, 1)}
              canMoveUp={index > 0 && !reordering && removingId === null}
              canMoveDown={index < accounts.length - 1 && !reordering && removingId === null}
              removing={removingId === account.id}
            />
          ))}
        </ul>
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
