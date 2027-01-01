import type { McpClientSecret, McpClientView, McpSnapshot, StoredDraft } from '@shared/mcp'
import {
  BanIcon,
  CableIcon,
  Loader2Icon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCwIcon,
  ShieldCheckIcon,
  SquareIcon,
  Trash2Icon,
  UsersIcon
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { ActivityPanel, ApprovalsPanel, DraftsPanel, RulesAndPanelsPanel } from './mcp/mcp-panels'
import {
  type AccountOption,
  ApproveClientDialog,
  ClientSecretDialog,
  ClientWizardDialog
} from './mcp/mcp-wizard'
import { fmtDate, PRESET_LABEL_KEYS } from './mcp/shared'

type TabKey = 'connections' | 'approvals' | 'drafts' | 'rules' | 'activity'

export function SettingsMcpPage(): React.JSX.Element {
  const { t, errorMessage, language } = useI18n()
  const location = useLocation()
  const params = useMemo(() => new URLSearchParams(location.search), [location.search])
  const initialSection = params.get('section') as TabKey | null
  const [tab, setTab] = useState<TabKey>(
    initialSection &&
      ['connections', 'approvals', 'drafts', 'rules', 'activity'].includes(initialSection)
      ? initialSection
      : 'connections'
  )
  const [draftFocusId, setDraftFocusId] = useState<string | null>(params.get('draftId'))

  const [snapshot, setSnapshot] = useState<McpSnapshot | null>(null)
  const [accounts, setAccounts] = useState<AccountOption[]>([])
  const [drafts, setDrafts] = useState<StoredDraft[]>([])
  const [rules, setRules] = useState<Awaited<ReturnType<typeof window.api.mcp.listRules>>>([])
  const [proposals, setProposals] = useState<
    Awaited<ReturnType<typeof window.api.mcp.listPanelProposals>>
  >([])
  const [busy, setBusy] = useState(false)
  const [testResult, setTestResult] = useState<string | null>(null)

  const [wizardOpen, setWizardOpen] = useState(false)
  const [editingClient, setEditingClient] = useState<McpClientView | null>(null)
  const [secret, setSecret] = useState<McpClientSecret | null>(null)
  const [approvingClient, setApprovingClient] = useState<McpClientView | null>(null)
  const [deletingClient, setDeletingClient] = useState<McpClientView | null>(null)

  const loadExtras = useCallback(async (): Promise<void> => {
    try {
      const [acc, dr, ru, pp] = await Promise.all([
        window.api.mcp.listAccounts(),
        window.api.mcp.listDrafts(),
        window.api.mcp.listRules(),
        window.api.mcp.listPanelProposals()
      ])
      setAccounts(acc)
      setDrafts(dr)
      setRules(ru)
      setProposals(pp)
    } catch (error) {
      console.error('[mcp-page] failed to load extras', error)
    }
  }, [])

  const refreshAll = useCallback(async (): Promise<void> => {
    try {
      const snap = await window.api.mcp.refresh()
      setSnapshot(snap)
      await loadExtras()
    } catch (error) {
      notify.failed(errorMessage(error))
    }
  }, [errorMessage, loadExtras])

  useEffect(() => {
    void refreshAll()
    const off = window.api.mcp.onChanged((next) => {
      setSnapshot(next)
      void loadExtras()
    })
    return off
  }, [refreshAll, loadExtras])

  useEffect(() => {
    if (
      initialSection &&
      ['connections', 'approvals', 'drafts', 'rules', 'activity'].includes(initialSection)
    ) {
      setTab(initialSection)
      if (initialSection === 'drafts') setDraftFocusId(params.get('draftId'))
    }
  }, [initialSection, params])

  async function runServiceAction(fn: () => Promise<McpSnapshot>): Promise<void> {
    setBusy(true)
    try {
      const next = await fn()
      setSnapshot(next)
      setTestResult(null)
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function handleUndo(undoId: string): Promise<void> {
    try {
      const result = await window.api.mcp.undo(undoId)
      if (result.ok) notify.completed(t('mcp.activity.undoDone', { message: result.message }))
      else notify.attention(t('mcp.activity.undoDone', { message: result.message }))
      await refreshAll()
    } catch (error) {
      notify.failed(errorMessage(error))
    }
  }

  async function revoke(client: McpClientView): Promise<void> {
    if (!window.confirm(t('mcp.client.confirmRevoke'))) return
    try {
      await window.api.mcp.revokeClient(client.id)
      await refreshAll()
    } catch (error) {
      notify.failed(errorMessage(error))
    }
  }

  async function rotate(client: McpClientView): Promise<void> {
    if (!window.confirm(t('mcp.client.confirmRotate'))) return
    try {
      const next = await window.api.mcp.rotateClient(client.id)
      setSecret(next)
      await refreshAll()
    } catch (error) {
      notify.failed(errorMessage(error))
    }
  }

  const service = snapshot?.service ?? { enabled: false, paused: false }
  const rawStatus = snapshot?.status ?? 'stopped'
  const displayStatus = !service.enabled
    ? 'stopped'
    : service.paused
      ? 'paused'
      : rawStatus === 'running'
        ? 'running'
        : rawStatus === 'error'
          ? 'error'
          : 'starting'

  const statusBadgeClass =
    displayStatus === 'running'
      ? 'bg-primary/15 text-primary'
      : displayStatus === 'paused'
        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
        : displayStatus === 'error'
          ? 'bg-destructive/10 text-destructive'
          : 'bg-muted text-muted-foreground'

  const pendingApprovalsCount = (snapshot?.approvals ?? []).filter(
    (a) => a.status === 'pending'
  ).length
  const tabs: { id: TabKey; label: string; badge?: number }[] = [
    { id: 'connections', label: t('mcp.tabs.connections') },
    { id: 'approvals', label: t('mcp.tabs.approvals'), badge: pendingApprovalsCount || undefined },
    { id: 'drafts', label: t('mcp.tabs.drafts') },
    { id: 'rules', label: t('mcp.tabs.rules') },
    { id: 'activity', label: t('mcp.tabs.activity') }
  ]

  if (!snapshot) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" />
        {t('mcp.common.loading')}
      </div>
    )
  }

  return (
    <section className="space-y-6" data-testid="mcp-settings-page">
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <CableIcon className="size-5 text-primary" />
          <h1 className="text-xl font-semibold tracking-tight">{t('mcp.title')}</h1>
        </div>
        <p className="text-sm leading-relaxed text-muted-foreground">{t('mcp.subtitle')}</p>
      </div>

      <div
        className="space-y-4 rounded-xl border bg-card p-4 shadow-xs"
        data-testid="mcp-service-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-semibold">{t('mcp.service.title')}</h2>
            <span
              className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium', statusBadgeClass)}
            >
              {t(`mcp.service.status.${displayStatus}` as never)}
            </span>
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
              {t('mcp.service.localOnly')}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{t('mcp.service.connectionsLabel', { count: snapshot.activeConnections })}</span>
            <span>·</span>
            <span>{t('mcp.service.pendingLabel', { count: snapshot.pendingCount })}</span>
          </div>
        </div>

        {snapshot.endpoint && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">{t('mcp.service.endpointLabel')}</span>
            <code className="rounded bg-muted px-2 py-0.5 font-mono break-all">
              {snapshot.endpoint}
            </code>
          </div>
        )}

        {snapshot.error && (
          <p className="rounded-lg bg-destructive/10 p-2.5 text-xs break-words text-destructive">
            {snapshot.error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={service.enabled ? 'outline' : 'default'}
            disabled={busy}
            onClick={() => void runServiceAction(() => window.api.mcp.setEnabled(!service.enabled))}
          >
            {service.enabled ? t('mcp.service.disable') : t('mcp.service.enable')}
          </Button>
          {service.enabled && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void runServiceAction(() => window.api.mcp.setPaused(!service.paused))}
            >
              {service.paused ? t('mcp.service.resume') : t('mcp.service.pause')}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !service.enabled}
            onClick={async () => {
              setBusy(true)
              try {
                const res = await window.api.mcp.testConnection()
                setTestResult(res.detail)
              } catch (error) {
                setTestResult(errorMessage(error))
              } finally {
                setBusy(false)
              }
            }}
          >
            {t('mcp.service.test')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void refreshAll()}
          >
            <RefreshCwIcon className="size-3.5" />
            {t('mcp.service.refresh')}
          </Button>
        </div>
        {testResult && (
          <p
            className="rounded bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground"
            data-testid="mcp-test-result"
          >
            {testResult}
          </p>
        )}

        <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
          <p>{t('mcp.service.noteLifecycle')}</p>
          <p>{t('mcp.service.noteSecurity')}</p>
        </div>
      </div>

      {snapshot.activeTasks.length > 0 && (
        <div
          className="space-y-2 rounded-xl border bg-card p-4 shadow-xs"
          data-testid="mcp-active-tasks"
        >
          <h2 className="text-sm font-semibold">{t('mcp.tasks.title')}</h2>
          {snapshot.activeTasks.map((task) => (
            <div
              key={task.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2 text-xs"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="font-medium">
                  {snapshot.clients.find((c) => c.id === task.clientId)?.name ?? task.clientId} ·{' '}
                  {task.tool}
                </div>
                <div className="text-muted-foreground break-words">
                  {task.message}
                  {task.total ? ` · ${task.progress}/${task.total}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {task.status === 'running' ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void window.api.mcp.controlTask(task.id, 'pause').then(() => refreshAll())
                    }
                  >
                    <PauseIcon className="size-3.5" />
                    {t('mcp.service.pause')}
                  </Button>
                ) : task.status === 'paused' ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void window.api.mcp.controlTask(task.id, 'resume').then(() => refreshAll())
                    }
                  >
                    <PlayIcon className="size-3.5" />
                    {t('mcp.service.resume')}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void window.api.mcp.controlTask(task.id, 'cancel').then(() => refreshAll())
                  }
                >
                  <SquareIcon className="size-3 text-destructive" />
                  <span className="text-destructive">{t('mcp.tasks.cancel')}</span>
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 border-b pb-2" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
              tab === item.id
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted'
            )}
          >
            {item.label}
            {item.badge ? (
              <span
                className={cn(
                  'rounded-full px-1.5 text-[10px]',
                  tab === item.id
                    ? 'bg-primary-foreground/20'
                    : 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                )}
              >
                {item.badge}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {tab === 'connections' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">{t('mcp.clients.title')}</h2>
              <p className="mt-1 text-xs text-muted-foreground">{t('mcp.clients.description')}</p>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setEditingClient(null)
                setWizardOpen(true)
              }}
            >
              <PlusIcon className="size-4" />
              {t('mcp.clients.add')}
            </Button>
          </div>

          {snapshot.clients.length === 0 ? (
            <div className="rounded-xl border border-dashed p-10 text-center text-xs text-muted-foreground">
              {t('mcp.clients.empty')}
            </div>
          ) : (
            <div className="space-y-3">
              {snapshot.clients.map((client) => {
                const badge =
                  client.status === 'active'
                    ? 'bg-primary/10 text-primary'
                    : client.status === 'pending'
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                      : 'bg-muted text-muted-foreground'
                return (
                  <div
                    key={client.id}
                    data-testid={`mcp-client-card-${client.id}`}
                    className="space-y-3 rounded-xl border bg-card p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold break-words">{client.name}</span>
                          <span
                            className={cn(
                              'rounded-full px-2 py-0.5 text-[11px] font-medium',
                              badge
                            )}
                          >
                            {t(`mcp.client.status.${client.status}` as never)}
                          </span>
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            {t(PRESET_LABEL_KEYS[client.preset])}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {t('mcp.client.accountsCount', { count: client.scope.accountIds.length })}{' '}
                          ·{' '}
                          {client.expiresAt === null
                            ? t('mcp.client.expiresNever')
                            : t('mcp.client.expiresAt', {
                                date: fmtDate(client.expiresAt, language, t('common.never'))
                              })}{' '}
                          ·{' '}
                          {client.lastUsedAt
                            ? t('mcp.client.lastUsed', {
                                date: fmtDate(client.lastUsedAt, language, t('common.never'))
                              })
                            : t('mcp.client.neverUsed')}
                        </p>
                        <p className="break-words text-xs text-muted-foreground">
                          {client.scope.accountIds
                            .map((id) => accounts.find((a) => a.id === id)?.email ?? id)
                            .join(', ')}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {client.status === 'pending' && (
                        <Button type="button" size="sm" onClick={() => setApprovingClient(client)}>
                          <ShieldCheckIcon className="size-3.5" />
                          {t('mcp.client.approve')}
                        </Button>
                      )}
                      {client.status !== 'revoked' && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditingClient(client)
                            setWizardOpen(true)
                          }}
                        >
                          <PencilIcon className="size-3.5" />
                          {t('mcp.client.edit')}
                        </Button>
                      )}
                      {client.status !== 'revoked' && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void rotate(client)}
                          >
                            <RotateCwIcon className="size-3.5" />
                            {t('mcp.client.rotate')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => void revoke(client)}
                          >
                            <BanIcon className="size-3.5 text-destructive" />
                            <span className="text-destructive">{t('mcp.client.revoke')}</span>
                          </Button>
                        </>
                      )}
                      {(client.status === 'revoked' || client.status === 'expired') && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setDeletingClient(client)}
                        >
                          <Trash2Icon className="size-3.5 text-destructive" />
                          <span className="text-destructive">{t('mcp.client.delete')}</span>
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          <div className="rounded-xl border bg-muted/20 p-4 text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <UsersIcon className="size-3.5" />
              {t('mcp.service.noteSecurity')}
            </div>
          </div>
        </div>
      )}

      {tab === 'approvals' && <ApprovalsPanel approvals={snapshot.approvals} onUndo={handleUndo} />}
      {tab === 'drafts' && (
        <DraftsPanel
          drafts={drafts}
          accounts={accounts}
          initialDraftId={draftFocusId}
          onRefresh={async () => {
            await refreshAll()
          }}
        />
      )}
      {tab === 'rules' && (
        <RulesAndPanelsPanel rules={rules} proposals={proposals} onRefresh={loadExtras} />
      )}
      {tab === 'activity' && (
        <ActivityPanel
          activity={snapshot.activity}
          clients={snapshot.clients.map((c) => ({ id: c.id, name: c.name }))}
          onUndo={handleUndo}
        />
      )}

      <ClientWizardDialog
        open={wizardOpen}
        editing={editingClient}
        accounts={accounts}
        onClose={() => setWizardOpen(false)}
        onCreatedSecret={(created) => setSecret(created)}
        onSaved={() => void refreshAll()}
      />
      <ClientSecretDialog secret={secret} onClose={() => setSecret(null)} />
      <ApproveClientDialog
        client={approvingClient}
        accounts={accounts}
        onClose={() => setApprovingClient(null)}
        onApproved={() => void refreshAll()}
      />
      <DeleteClientDialog
        client={deletingClient}
        onClose={() => setDeletingClient(null)}
        onDeleted={() => void refreshAll()}
      />
    </section>
  )
}

function DeleteClientDialog({
  client,
  onClose,
  onDeleted
}: {
  client: McpClientView | null
  onClose: () => void
  onDeleted: () => void
}): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [busy, setBusy] = useState(false)

  async function confirmDelete(): Promise<void> {
    if (!client) return
    setBusy(true)
    try {
      await window.api.mcp.deleteClient(client.id)
      notify.completed(t('mcp.client.deleted'))
      onDeleted()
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
      <DialogContent data-testid="mcp-delete-client-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Trash2Icon className="size-5 text-destructive" />
            {t('mcp.client.deleteTitle')}
          </DialogTitle>
          <DialogDescription>
            {client
              ? t('mcp.client.deleteDescription', {
                  name: client.name
                })
              : ''}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => void confirmDelete()}
          >
            {busy ? (
              <Loader2Icon className="size-3.5 animate-spin" />
            ) : (
              <Trash2Icon className="size-3.5" />
            )}
            {t('mcp.client.deleteConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
