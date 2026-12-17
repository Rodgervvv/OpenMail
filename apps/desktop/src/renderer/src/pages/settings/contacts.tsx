import type { MacContactsState } from '@shared/settings'
import { CheckIcon, Loader2Icon, RefreshCwIcon, UsersIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'

type AsyncState =
  | 'idle'
  | 'checking'
  | 'permission'
  | 'importing'
  | 'disconnecting'
  | 'error'
  | 'success'

export function SettingsContactsPage(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [state, setState] = useState<MacContactsState | null>(null)
  const [action, setAction] = useState<AsyncState>('idle')
  const [error, setError] = useState<string | null>(null)
  const [lastCount, setLastCount] = useState<number | null>(null)

  useEffect(() => {
    window.api.contacts
      .macState()
      .then(setState)
      .catch((err) => setError(errorMessage(err)))
  }, [errorMessage])

  async function refresh(): Promise<void> {
    setAction('checking')
    setError(null)
    try {
      setState(await window.api.contacts.macState())
      setAction('idle')
    } catch (err) {
      setAction('error')
      setError(errorMessage(err))
    }
  }

  async function handleConnect(): Promise<void> {
    setAction('permission')
    setError(null)
    try {
      await window.api.contacts.macRequestAccess()
      const next = await window.api.contacts.macState()
      setState(next)
      if (next.status === 'authorized' && next.storedAddresses === 0) {
        await handleImport()
        return
      }
      setAction('idle')
    } catch (err) {
      setError(errorMessage(err))
      setAction('error')
    }
  }

  async function handleImport(): Promise<void> {
    setAction('importing')
    setError(null)
    try {
      const result = await window.api.contacts.macImport()
      setLastCount(result.addressesStored)
      setState(await window.api.contacts.macState())
      setAction('success')
    } catch (err) {
      setError(errorMessage(err))
      setAction('error')
    }
  }

  async function handleDisconnect(): Promise<void> {
    setAction('disconnecting')
    setError(null)
    try {
      const next = await window.api.contacts.macDisconnect()
      setState(next)
      setLastCount(null)
      setAction('idle')
    } catch (err) {
      setError(errorMessage(err))
      setAction('error')
    }
  }

  function handleOpenSettings(): void {
    window.api.permissions.openSettings('contacts').catch((err) => setError(errorMessage(err)))
  }

  if (!state) {
    return (
      <div className="space-y-2 text-sm text-muted-foreground" role="status">
        <p>{error || t('common.loading')}</p>
        {error && (
          <Button size="sm" variant="outline" onClick={refresh}>
            {t('common.retry')}
          </Button>
        )}
      </div>
    )
  }
  const busy =
    action === 'permission' ||
    action === 'importing' ||
    action === 'checking' ||
    action === 'disconnecting'

  if (state.status === 'unsupported') {
    return (
      <section className="space-y-3">
        <Header />
        <p className="text-sm text-muted-foreground">{t('contactsSettings.macosOnly')}</p>
      </section>
    )
  }

  return (
    <section className="space-y-4">
      <Header />

      <div className="rounded-md border bg-card p-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="font-medium">{t('contactsSettings.macName')}</div>
            <StatusLine state={state} lastCount={lastCount} />
          </div>
          <StatusBadge status={state.status} />
        </div>

        {state.status === 'notDetermined' && (
          <div className="mt-4 flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">{t('contactsSettings.connectHint')}</p>
            <Button onClick={handleConnect} disabled={busy} className="w-fit">
              {action === 'permission' ? (
                <Loader2Icon className="motion-safe:animate-spin" />
              ) : (
                <UsersIcon />
              )}
              {t(
                action === 'permission'
                  ? 'contactsSettings.awaitingPermission'
                  : 'contactsSettings.connect'
              )}
            </Button>
          </div>
        )}

        {state.status === 'denied' && (
          <div className="mt-4 space-y-2">
            <p className="text-xs text-muted-foreground">
              {t('contactsSettings.deniedHintPrefix')}{' '}
              <span className="font-medium text-foreground">
                System Settings → Privacy &amp; Security → Contacts
              </span>
              {t('contactsSettings.deniedHintSuffix')}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={handleOpenSettings} disabled={busy}>
                {t('permissionsPage.openSettings')}
              </Button>
              <Button variant="ghost" onClick={refresh} disabled={busy}>
                {action === 'checking' ? (
                  <Loader2Icon className="motion-safe:animate-spin" />
                ) : (
                  <RefreshCwIcon />
                )}
                {t('contactsSettings.checkAgain')}
              </Button>
            </div>
          </div>
        )}

        {state.status === 'restricted' && (
          <p className="mt-3 text-xs text-muted-foreground">
            {t('contactsSettings.restrictedHint')}
          </p>
        )}

        {state.status === 'authorized' && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button onClick={handleImport} disabled={busy}>
              {action === 'importing' ? (
                <Loader2Icon className="motion-safe:animate-spin" />
              ) : (
                <RefreshCwIcon />
              )}
              {action === 'importing'
                ? t('contactsSettings.importing')
                : state.storedAddresses === 0
                  ? t('contactsSettings.importNow')
                  : t('contactsSettings.refreshImport')}
            </Button>
            {state.storedAddresses > 0 && (
              <Button variant="outline" onClick={handleDisconnect} disabled={busy}>
                {action === 'disconnecting' && <Loader2Icon className="motion-safe:animate-spin" />}
                {t('contactsSettings.disconnect')}
              </Button>
            )}
          </div>
        )}

        {error && (
          <div className="mt-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        {action === 'success' && !error && (
          <div role="status" className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <CheckIcon className="size-3.5 text-emerald-500" /> {t('contactsSettings.imported')}
          </div>
        )}
      </div>
    </section>
  )
}

function Header(): React.JSX.Element {
  const t = useI18n().t
  return (
    <div>
      <h2 className="text-lg font-semibold">{t('contactsSettings.title')}</h2>
      <p className="text-sm text-muted-foreground">{t('contactsSettings.description')}</p>
    </div>
  )
}

function StatusLine({
  state,
  lastCount
}: {
  state: MacContactsState
  lastCount: number | null
}): React.JSX.Element {
  const t = useI18n().t
  if (state.status !== 'authorized') {
    return (
      <span className="text-xs text-muted-foreground">
        {state.status === 'notDetermined'
          ? t('contactsSettings.notConnectedYet')
          : state.status === 'denied'
            ? t('contactsSettings.permissionDenied')
            : t('contactsSettings.blocked')}
      </span>
    )
  }
  const count = lastCount ?? state.storedAddresses
  return (
    <span className="text-xs text-muted-foreground">
      {t('contactsSettings.importedSummary', {
        count,
        when:
          state.lastImportedAt == null
            ? t('common.never')
            : new Date(state.lastImportedAt).toLocaleString()
      })}
    </span>
  )
}

function StatusBadge({ status }: { status: MacContactsState['status'] }): React.JSX.Element {
  const t = useI18n().t
  const label =
    status === 'authorized'
      ? t('contactsSettings.connected')
      : status === 'denied'
        ? t('contactsSettings.denied')
        : status === 'restricted'
          ? t('contactsSettings.restricted')
          : t('contactsSettings.notConnected')
  const tone =
    status === 'authorized'
      ? 'bg-emerald-500/15 text-emerald-600'
      : status === 'denied' || status === 'restricted'
        ? 'bg-destructive/15 text-destructive'
        : 'bg-muted text-muted-foreground'
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{label}</span>
}
