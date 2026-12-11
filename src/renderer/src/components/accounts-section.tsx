import { type Account, FETCH_WINDOWS, IMAP_PROVIDERS } from '@shared/settings'
import { ChevronDownIcon, ChevronUpIcon, MailIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AddAccountDialog } from '@/components/add-account-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { type TFunction, useT } from '@/lib/i18n'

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
  canMoveDown
}: {
  account: Account
  onChange: (next: Account) => void
  onRemove: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  canMoveUp: boolean
  canMoveDown: boolean
}): React.JSX.Element {
  const t = useT()
  const [label, setLabel] = useState<string>(account.label ?? '')

  // Keep local input in sync if the parent updates the account (e.g., after another save).
  useEffect(() => {
    setLabel(account.label ?? '')
  }, [account.label])

  async function commitLabel(): Promise<void> {
    const next = label.trim()
    const current = account.label ?? ''
    if (next === current) return
    const updated = await window.api.accounts.setLabel(account.id, next.length > 0 ? next : null)
    onChange(updated)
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
        aria-label={t('accounts.remove', { email: account.email })}
      >
        <Trash2Icon />
      </Button>
    </li>
  )
}

export function AccountsSection(): React.JSX.Element {
  const t = useT()
  const navigate = useNavigate()
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  /** The account just added, held until the dialog's confirmation is closed. */
  const [addedAccount, setAddedAccount] = useState<Account | null>(null)

  useEffect(() => {
    window.api.accounts.list().then(setAccounts)
  }, [])

  async function handleRemove(id: string): Promise<void> {
    await window.api.accounts.remove(id)
    setAccounts((current) => (current ? current.filter((a) => a.id !== id) : current))
  }

  /** After the confirmation, jump to the new account's inbox where mail lands. */
  function handleAddedDone(): void {
    const account = addedAccount
    setAddedAccount(null)
    if (!account) return
    navigate(`/inbox/${account.id}`)
  }

  function handleUpdate(updated: Account): void {
    setAccounts((current) =>
      current ? current.map((a) => (a.id === updated.id ? updated : a)) : current
    )
  }

  async function handleMove(index: number, delta: -1 | 1): Promise<void> {
    if (!accounts) return
    const target = index + delta
    if (target < 0 || target >= accounts.length) return
    const next = accounts.slice()
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    setAccounts(next)
    try {
      const saved = await window.api.accounts.reorder(next.map((a) => a.id))
      setAccounts(saved)
    } catch (err) {
      // Revert on failure.
      setAccounts(accounts)
      console.error('[accounts] reorder failed:', err)
    }
  }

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

      {accounts === null ? (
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
              canMoveUp={index > 0}
              canMoveDown={index < accounts.length - 1}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
