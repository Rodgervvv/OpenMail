import type { MessageKey } from '@shared/i18n'
import type { PermissionSnapshot, PermissionStatus } from '@shared/permissions'
import type { MacContactsState } from '@shared/settings'
import {
  CableIcon,
  FolderOpenIcon,
  Loader2Icon,
  MailIcon,
  NetworkIcon,
  RefreshCwIcon,
  UsersIcon
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'
import { cn } from '@/lib/utils'

function statusKey(
  status: PermissionStatus | 'confirmed' | 'notDetermined' | 'restricted'
): MessageKey {
  return `permissionsPage.status.${status}` as MessageKey
}

function PermissionCard({
  icon: Icon,
  title,
  description,
  status,
  statusLabel,
  children
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  description: string
  status: PermissionStatus | 'confirmed' | 'notDetermined' | 'restricted'
  statusLabel: string
  children?: React.ReactNode
}): React.JSX.Element {
  const denied = status === 'denied' || status === 'restricted'
  return (
    <div className="rounded-xl bg-card p-4 shadow-sm">
      <div className="flex items-start gap-3">
        <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h3 className="text-sm font-semibold">{title}</h3>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[11px] font-medium',
                denied
                  ? 'bg-destructive/10 text-destructive'
                  : status === 'allowed' || status === 'confirmed'
                    ? 'bg-primary/10 text-primary'
                    : 'bg-muted text-muted-foreground'
              )}
            >
              {statusLabel}
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
          {children && <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>}
        </div>
      </div>
    </div>
  )
}

export function SettingsPermissionsPage(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [snapshot, setSnapshot] = useState<PermissionSnapshot | null>(null)
  const [contacts, setContacts] = useState<MacContactsState | null>(null)
  const [hasAccounts, setHasAccounts] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [fetching, setFetching] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true)
    try {
      const [nextSnapshot, nextContacts, accountList] = await Promise.all([
        window.api.permissions.getSnapshot(),
        window.api.contacts.macState(),
        window.api.accounts.list()
      ])
      setSnapshot((current) =>
        !current || nextSnapshot.revision >= current.revision ? nextSnapshot : current
      )
      setContacts(nextContacts)
      setHasAccounts(accountList.length > 0)
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setRefreshing(false)
    }
  }, [errorMessage])

  useEffect(() => {
    void refresh()
    return window.api.permissions.onChanged((next) =>
      setSnapshot((current) => (!current || next.revision >= current.revision ? next : current))
    )
  }, [refresh])

  async function handleFetchMail(): Promise<void> {
    setFetching(true)
    try {
      await window.api.sync.fetchAll()
      await refresh()
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setFetching(false)
    }
  }

  function handleOpenSettings(target: 'contacts' | 'localNetwork'): void {
    window.api.permissions.openSettings(target).catch((error) => notify.failed(errorMessage(error)))
  }

  const keychainStatus = snapshot?.statuses.keychain ?? 'needs'
  const networkStatus = snapshot?.statuses.localNetwork ?? 'needs'
  const folderStatus = snapshot?.statuses.folder ?? 'needs'
  const contactStatus = !contacts
    ? 'needs'
    : contacts.status === 'authorized'
      ? 'confirmed'
      : contacts.status === 'denied'
        ? 'denied'
        : contacts.status === 'restricted'
          ? 'restricted'
          : contacts.status === 'notDetermined'
            ? 'notDetermined'
            : 'unavailable'

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-base font-semibold">{t('permissionsPage.title')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('permissionsPage.description')}</p>
      </div>

      <div className="space-y-3">
        <PermissionCard
          icon={MailIcon}
          title={t('permissionsPage.mailTitle')}
          description={t('permissionsPage.mailDescription')}
          status={keychainStatus}
          statusLabel={t(statusKey(keychainStatus))}
        >
          {keychainStatus !== 'unavailable' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!hasAccounts || fetching}
              title={hasAccounts ? undefined : t('permissionsPage.noAccounts')}
              onClick={() => void handleFetchMail()}
            >
              {fetching ? <Loader2Icon className="motion-safe:animate-spin" /> : <RefreshCwIcon />}
              {t('permissionsPage.retryMail')}
            </Button>
          )}
        </PermissionCard>

        <PermissionCard
          icon={UsersIcon}
          title={t('permissionsPage.contactsTitle')}
          description={t('permissionsPage.contactsDescription')}
          status={contactStatus}
          statusLabel={t(statusKey(contactStatus))}
        >
          {contactStatus === 'notDetermined' && (
            <Button asChild size="sm" variant="outline">
              <Link to="/settings/contacts">
                <UsersIcon />
                {t('contactsSettings.connect')}
              </Link>
            </Button>
          )}
          {contactStatus === 'denied' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => handleOpenSettings('contacts')}
            >
              {t('permissionsPage.openSettings')}
            </Button>
          )}
          {(contactStatus === 'notDetermined' || contactStatus === 'confirmed') && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              <RefreshCwIcon className={refreshing ? 'motion-safe:animate-spin' : undefined} />
              {t('permissionsPage.refresh')}
            </Button>
          )}
        </PermissionCard>

        <PermissionCard
          icon={NetworkIcon}
          title={t('permissionsPage.networkTitle')}
          description={t('permissionsPage.networkDescription')}
          status={networkStatus}
          statusLabel={t(statusKey(networkStatus))}
        >
          {networkStatus !== 'unavailable' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => handleOpenSettings('localNetwork')}
            >
              {t('permissionsPage.openSettings')}
            </Button>
          )}
        </PermissionCard>

        <PermissionCard
          icon={FolderOpenIcon}
          title={t('permissionsPage.filesTitle')}
          description={t('permissionsPage.filesDescription')}
          status={folderStatus}
          statusLabel={t(statusKey(folderStatus))}
        />

        <PermissionCard
          icon={CableIcon}
          title={t('mcp.permissionsCard.title')}
          description={t('mcp.permissionsCard.description')}
          status="confirmed"
          statusLabel={t('mcp.service.localOnly')}
        >
          <Button asChild size="sm" variant="outline">
            <Link to="/settings/mcp">{t('mcp.permissionsCard.action')}</Link>
          </Button>
        </PermissionCard>
      </div>
    </section>
  )
}
