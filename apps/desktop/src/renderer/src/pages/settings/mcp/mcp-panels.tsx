import type {
  McpActivityView,
  McpApprovalItem,
  McpApprovalView,
  McpPanelProposalView,
  McpRuleView,
  StoredDraft
} from '@shared/mcp'
import type { EmailAddress } from '@shared/settings'
import { Loader2Icon, RotateCcwIcon, SendIcon, Trash2Icon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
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
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { fmtDate, nativeSelectClass } from './shared'

function StatusPill({ tone, label }: { tone: string; label: string }): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium',
        tone
      )}
    >
      {label}
    </span>
  )
}

function previewRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function formatAddresses(list: unknown): string {
  if (!Array.isArray(list)) return ''
  return list
    .map((item) => {
      if (typeof item === 'string') return item
      const obj = item as { name?: string | null; address?: string }
      return obj?.name ? `${obj.name} <${obj.address}>` : String(obj?.address ?? '')
    })
    .filter(Boolean)
    .join(', ')
}

function StructuredPreview({ preview }: { preview: unknown }): React.JSX.Element {
  const p = previewRecord(preview)
  const rows: [string, string][] = []
  const push = (label: string, value: unknown) => {
    if (value === undefined || value === null) return
    if (Array.isArray(value)) {
      if (value.length && typeof value[0] === 'object')
        rows.push([label, JSON.stringify(value, null, 2)])
      else if (value.length) rows.push([label, value.join(', ')])
      return
    }
    if (typeof value === 'object') {
      rows.push([label, JSON.stringify(value, null, 2)])
      return
    }
    rows.push([label, String(value)])
  }
  if (Array.isArray(p.to)) push('To', formatAddresses(p.to) || p.to)
  if (Array.isArray(p.cc)) push('Cc', formatAddresses(p.cc))
  if (Array.isArray(p.bcc)) push('Bcc', formatAddresses(p.bcc))
  for (const key of [
    'from',
    'subject',
    'bodyText',
    'warning',
    'effect',
    'destination',
    'note',
    'patch',
    'before',
    'after',
    'target'
  ]) {
    if (p[key] !== undefined) push(key, p[key])
  }
  const messages = Array.isArray(p.messages) ? p.messages.slice(0, 20) : []
  return (
    <div className="space-y-2 text-xs">
      {rows.length > 0 && (
        <dl className="space-y-1">
          {rows.map(([k, v]) => (
            <div key={k} className="grid gap-1 sm:grid-cols-[90px_1fr]">
              <dt className="font-semibold text-muted-foreground">{k}</dt>
              <dd className="break-words whitespace-pre-wrap">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {messages.length > 0 && (
        <ul className="space-y-1 rounded border bg-muted/20 p-2">
          {messages.map((m) => {
            const item = previewRecord(m)
            return (
              <li
                key={`${String(item.accountId ?? '')}:${String(item.folder ?? '')}:${String(item.uidValidity ?? '')}:${String(item.uid ?? '')}:${String(item.messageId ?? '')}`}
                className="break-words"
              >
                <span className="font-medium">{String(item.subject ?? '(no subject)')}</span>{' '}
                <span className="text-muted-foreground">
                  {item.from ? `· ${formatAddresses([item.from]) || String(item.from)}` : ''} · uid{' '}
                  {String(item.uid ?? '')}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <details className="rounded border bg-muted/20 p-2">
        <summary className="cursor-pointer text-[11px] text-muted-foreground">JSON</summary>
        <pre className="mt-1 max-h-64 overflow-auto text-[11px] whitespace-pre-wrap break-all">
          {JSON.stringify(preview ?? null, null, 2)}
        </pre>
      </details>
    </div>
  )
}

export function ApprovalsPanel({
  approvals,
  onUndo
}: {
  approvals: McpApprovalView[]
  onUndo: (undoId: string) => Promise<void>
}): React.JSX.Element {
  const { t, errorMessage, language } = useI18n()
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const initializedIds = useRef(new Set<string>())
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    setSelected((prev) => {
      const next = { ...prev }
      for (const item of approvals) {
        if (!initializedIds.current.has(item.id)) {
          initializedIds.current.add(item.id)
          next[item.id] = (item.items ?? []).map((entry) => entry.id)
        }
      }
      return next
    })
  }, [approvals])

  const statusTone: Record<string, string> = {
    pending: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
    approved: 'bg-primary/15 text-primary',
    executing: 'bg-primary/15 text-primary',
    completed: 'bg-primary/10 text-primary',
    rejected: 'bg-muted text-muted-foreground',
    expired: 'bg-muted text-muted-foreground',
    failed: 'bg-destructive/10 text-destructive',
    unknown: 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
  }

  const visible = approvals.slice(0, 80)

  async function decide(item: McpApprovalView, decision: 'approve' | 'reject'): Promise<void> {
    setBusyId(item.id)
    try {
      const ids = item.items ? (selected[item.id] ?? item.items.map((x) => x.id)) : undefined
      await window.api.mcp.respondApproval(item.id, decision, ids)
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-base font-semibold">{t('mcp.approvals.title')}</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {t('mcp.approvals.description')}
        </p>
      </div>
      {visible.length === 0 ? (
        <div className="rounded-xl border border-dashed p-8 text-center text-xs text-muted-foreground">
          {t('mcp.approvals.empty')}
        </div>
      ) : (
        visible.map((item) => {
          const items: McpApprovalItem[] | null = item.items
          const chosen = selected[item.id] ?? (items ? items.map((x) => x.id) : [])
          const pending = item.status === 'pending'
          return (
            <div
              key={item.id}
              className={cn(
                'rounded-xl border bg-card p-4 shadow-xs',
                pending && 'border-amber-500/40'
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill
                      tone={statusTone[item.status] ?? 'bg-muted'}
                      label={t(`mcp.approvalStatus.${item.status}` as never)}
                    />
                    <span className="text-xs font-semibold">{item.clientName}</span>
                    <code className="text-xs text-muted-foreground">{item.tool}</code>
                  </div>
                  <p className="mt-1.5 break-words text-sm font-medium">{item.summary}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {fmtDate(item.createdAt, language, t('common.never'))} ·{' '}
                    {t('mcp.client.expiresAt', {
                      date: fmtDate(item.expiresAt, language, t('common.never'))
                    })}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setExpanded((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                >
                  {expanded[item.id] ? t('mcp.approvals.hideDetails') : t('mcp.approvals.details')}
                </Button>
              </div>

              {(expanded[item.id] || pending) && (
                <div className="mt-3 rounded-lg border bg-background/50 p-3">
                  <StructuredPreview preview={item.preview} />
                </div>
              )}

              {items && items.length > 0 && (
                <div className="mt-3 space-y-1.5 rounded-lg border p-3">
                  <p className="text-xs font-medium">
                    {t('mcp.approvals.itemsLabel', {
                      count: items.length,
                      selected: pending ? chosen.length : chosen.length
                    })}
                  </p>
                  <div className="max-h-56 space-y-1 overflow-y-auto">
                    {items.map((entry) => {
                      const checked = chosen.includes(entry.id)
                      return (
                        <label
                          key={entry.id}
                          className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/40"
                        >
                          <input
                            type="checkbox"
                            disabled={!pending}
                            checked={checked}
                            className="mt-0.5 accent-primary"
                            onChange={() =>
                              setSelected((prev) => ({
                                ...prev,
                                [item.id]: checked
                                  ? (prev[item.id] ?? items.map((x) => x.id)).filter(
                                      (id) => id !== entry.id
                                    )
                                  : [...(prev[item.id] ?? items.map((x) => x.id)), entry.id]
                              }))
                            }
                          />
                          <span className="min-w-0 break-words">
                            <span className="font-medium">{entry.label}</span>
                            {entry.detail && (
                              <span className="ml-1.5 text-muted-foreground">{entry.detail}</span>
                            )}
                          </span>
                        </label>
                      )
                    })}
                  </div>
                </div>
              )}

              {item.kind === 'read' && pending && (
                <p className="mt-2 text-xs text-muted-foreground">{t('mcp.approvals.readHint')}</p>
              )}
              {(item.resultSummary || item.error) && !pending && (
                <p
                  className={cn(
                    'mt-2 break-words text-xs',
                    item.error ? 'text-destructive' : 'text-muted-foreground'
                  )}
                >
                  {item.error || item.resultSummary}
                </p>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {pending && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        busyId === item.id || (Boolean(items?.length) && chosen.length === 0)
                      }
                      onClick={() => void decide(item, 'approve')}
                    >
                      {busyId === item.id && <Loader2Icon className="size-3.5 animate-spin" />}
                      {items?.length
                        ? t('mcp.approvals.approveSelected', { count: chosen.length })
                        : t('mcp.approvals.approve')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyId === item.id}
                      onClick={() => void decide(item, 'reject')}
                    >
                      {t('mcp.approvals.reject')}
                    </Button>
                  </>
                )}
                {item.undoId && item.status === 'completed' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void onUndo(item.undoId as string)}
                  >
                    <RotateCcwIcon className="size-3.5" />
                    {t('mcp.approvals.undo')}
                  </Button>
                )}
              </div>
            </div>
          )
        })
      )}
    </section>
  )
}

function addressesToString(list: EmailAddress[]): string {
  return list
    .map((item) => (item.name ? `${item.name} <${item.address}>` : item.address))
    .join(', ')
}

function stringToAddresses(raw: string): EmailAddress[] {
  return raw
    .split(/[,;\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = /^(.*?)\s*<([^>]+)>$/.exec(part)
      if (match)
        return { name: match[1].replace(/^"|"$/g, '').trim() || null, address: match[2].trim() }
      return { name: null, address: part }
    })
}

export function DraftsPanel({
  drafts,
  accounts,
  initialDraftId,
  onRefresh
}: {
  drafts: StoredDraft[]
  accounts: { id: string; email: string }[]
  initialDraftId?: string | null
  onRefresh: () => Promise<void>
}): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [to, setTo] = useState('')
  const [cc, setCc] = useState('')
  const [bcc, setBcc] = useState('')
  const [subject, setSubject] = useState('')
  const [bodyText, setBodyText] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmSendOpen, setConfirmSendOpen] = useState(false)

  const activeDraft = useMemo(() => {
    if (selectedId) return drafts.find((d) => d.id === selectedId) ?? null
    if (initialDraftId) return drafts.find((d) => d.id === initialDraftId) ?? null
    return drafts[0] ?? null
  }, [drafts, selectedId, initialDraftId])
  const activeDraftId = activeDraft?.id ?? null
  const activeDraftTo = addressesToString(activeDraft?.to ?? [])
  const activeDraftCc = addressesToString(activeDraft?.cc ?? [])
  const activeDraftBcc = addressesToString(activeDraft?.bcc ?? [])
  const activeDraftSubject = activeDraft?.subject ?? ''
  const activeDraftBodyText = activeDraft?.bodyText ?? ''

  useEffect(() => {
    if (!activeDraftId) return
    setTo(activeDraftTo)
    setCc(activeDraftCc)
    setBcc(activeDraftBcc)
    setSubject(activeDraftSubject)
    setBodyText(activeDraftBodyText)
  }, [
    activeDraftId,
    activeDraftTo,
    activeDraftCc,
    activeDraftBcc,
    activeDraftSubject,
    activeDraftBodyText
  ])

  async function saveDraft(): Promise<boolean> {
    if (!activeDraft) return false
    setBusy(true)
    try {
      await window.api.mcp.updateDraftFromUi(activeDraft.id, activeDraft.revision, {
        to: stringToAddresses(to),
        cc: stringToAddresses(cc),
        bcc: stringToAddresses(bcc),
        subject,
        bodyText
      })
      await onRefresh()
      notify.completed(t('mcp.drafts.saved'))
      return true
    } catch (error) {
      notify.failed(errorMessage(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function sendDraft(): Promise<void> {
    if (!activeDraft) return
    setBusy(true)
    try {
      const saved = await saveDraft()
      if (!saved) {
        setConfirmSendOpen(false)
        return
      }
      // Read fresh revision after save; save bumps revision only if values changed.
      const latest = (await window.api.mcp.listDrafts()).find((d) => d.id === activeDraft.id)
      if (!latest) throw new Error('Draft not found after saving')
      const res = await window.api.mcp.sendDraftFromUi(latest.id, latest.revision)
      setConfirmSendOpen(false)
      if (res.status === 'sent') notify.completed(res.detail)
      else if (res.status === 'unknown') notify.attention(res.detail)
      else notify.failed(res.detail)
      await onRefresh()
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const unknownDrafts = drafts.filter((d) => d.status === 'unknown')

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-base font-semibold">{t('mcp.drafts.title')}</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {t('mcp.drafts.description')}
        </p>
      </div>

      {unknownDrafts.map((d) => (
        <div
          key={d.id}
          className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300"
        >
          {t('mcp.drafts.unknownWarning', { subject: d.subject || d.id })}
        </div>
      ))}

      {drafts.length === 0 ? (
        <div className="rounded-xl border border-dashed p-8 text-center text-xs text-muted-foreground">
          {t('mcp.drafts.empty')}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
          <div className="max-h-[540px] space-y-1.5 overflow-y-auto rounded-xl border p-2">
            {drafts.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setSelectedId(d.id)}
                className={cn(
                  'w-full rounded-lg p-2.5 text-left text-xs transition-colors',
                  activeDraft?.id === d.id ? 'bg-primary/10 text-foreground' : 'hover:bg-muted/60'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{d.subject || '(no subject)'}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {t(`mcp.drafts.status.${d.status}` as never)}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-muted-foreground">{formatAddresses(d.to)}</p>
              </button>
            ))}
          </div>

          {activeDraft && (
            <div className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
              <p className="text-xs text-muted-foreground">
                {t('mcp.drafts.fromAccount', {
                  email:
                    accounts.find((a) => a.id === activeDraft.accountId)?.email ??
                    activeDraft.accountId
                })}{' '}
                ·{' '}
                <span className="font-medium">
                  {t(`mcp.drafts.status.${activeDraft.status}` as never)}
                </span>
              </p>
              {activeDraft.statusDetail && (
                <p className="rounded bg-muted/50 p-2 text-xs text-muted-foreground">
                  {activeDraft.statusDetail}
                </p>
              )}
              {activeDraft.attachments.length > 0 && (
                <div className="text-xs text-muted-foreground">
                  {t('mcp.drafts.attachmentsLabel', { count: activeDraft.attachments.length })}:{' '}
                  {activeDraft.attachments.map((a) => `${a.filename} (${a.size} B)`).join(', ')}
                </div>
              )}
              <div className="space-y-1.5">
                <Label className="text-xs" htmlFor="mcp-draft-to">
                  {t('mcp.drafts.to')}
                </Label>
                <Input
                  id="mcp-draft-to"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  disabled={activeDraft.status !== 'draft'}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs">{t('mcp.drafts.cc')}</Label>
                  <Input
                    value={cc}
                    onChange={(e) => setCc(e.target.value)}
                    disabled={activeDraft.status !== 'draft'}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">{t('mcp.drafts.bcc')}</Label>
                  <Input
                    value={bcc}
                    onChange={(e) => setBcc(e.target.value)}
                    disabled={activeDraft.status !== 'draft'}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs" htmlFor="mcp-draft-subject">
                  {t('mcp.drafts.subject')}
                </Label>
                <Input
                  id="mcp-draft-subject"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  disabled={activeDraft.status !== 'draft'}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs" htmlFor="mcp-draft-body">
                  {t('mcp.drafts.body')}
                </Label>
                <Textarea
                  id="mcp-draft-body"
                  rows={10}
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  disabled={activeDraft.status !== 'draft'}
                />
              </div>
              {activeDraft.status === 'draft' && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void saveDraft()}
                  >
                    {t('mcp.drafts.save')}
                  </Button>
                  <Button type="button" disabled={busy} onClick={() => setConfirmSendOpen(true)}>
                    <SendIcon className="size-4" />
                    {t('mcp.drafts.send')}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <Dialog open={confirmSendOpen} onOpenChange={setConfirmSendOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t('mcp.drafts.sendConfirmTitle')}</DialogTitle>
            <DialogDescription>{t('mcp.drafts.sendConfirmDesc')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs">
            <p>
              <strong>
                {t('mcp.drafts.fromAccount', {
                  email:
                    accounts.find((a) => a.id === activeDraft?.accountId)?.email ??
                    activeDraft?.accountId ??
                    ''
                })}
              </strong>
            </p>
            <p>
              <strong>{t('mcp.drafts.to')}:</strong> {to}
            </p>
            {cc && (
              <p>
                <strong>{t('mcp.drafts.cc')}:</strong> {cc}
              </p>
            )}
            {bcc && (
              <p className="text-amber-700 dark:text-amber-400">
                <strong>{t('mcp.drafts.bcc')}:</strong> {bcc}
              </p>
            )}
            <p>
              <strong>{t('mcp.drafts.subject')}:</strong> {subject}
            </p>
            <pre className="max-h-60 overflow-auto rounded border bg-muted/30 p-3 whitespace-pre-wrap break-words">
              {bodyText}
            </pre>
            {activeDraft && activeDraft.attachments.length > 0 && (
              <p>
                <strong>
                  {t('mcp.drafts.attachmentsLabel', { count: activeDraft.attachments.length })}:
                </strong>{' '}
                {activeDraft.attachments.map((a) => a.filename).join(', ')}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmSendOpen(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button type="button" disabled={busy} onClick={() => void sendDraft()}>
              {t('mcp.drafts.sendConfirmButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

export function RulesAndPanelsPanel({
  rules,
  proposals,
  onRefresh
}: {
  rules: McpRuleView[]
  proposals: (McpPanelProposalView & { clientName: string })[]
  onRefresh: () => Promise<void>
}): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [busyId, setBusyId] = useState<string | null>(null)

  async function manageRule(input: {
    action: 'setEnabled' | 'rollback' | 'delete'
    id: string
    expectedRevision?: number
    enabled?: boolean
  }): Promise<void> {
    setBusyId(input.id)
    try {
      const res = await window.api.mcp.manageRuleFromUi(input)
      if (!res.ok) notify.failed(res.message)
      await onRefresh()
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusyId(null)
    }
  }

  async function respondProposal(id: string, decision: 'approve' | 'reject'): Promise<void> {
    setBusyId(id)
    try {
      await window.api.mcp.respondPanelProposal(id, decision)
      await onRefresh()
    } catch (error) {
      notify.failed(errorMessage(error))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="space-y-6">
      <div className="space-y-3">
        <div>
          <h2 className="text-base font-semibold">{t('mcp.rules.title')}</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t('mcp.rules.description')}
          </p>
        </div>
        {rules.length === 0 ? (
          <div className="rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
            {t('mcp.rules.empty')}
          </div>
        ) : (
          rules.map((rule) => (
            <div key={rule.id} className="space-y-2 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold">{rule.name}</span>
                  <StatusPill
                    tone={
                      rule.enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
                    }
                    label={rule.enabled ? t('mcp.rules.enabled') : t('mcp.rules.disabled')}
                  />
                  <span className="text-xs text-muted-foreground">
                    {t('mcp.rules.hits', { count: rule.hitCount })}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyId === rule.id}
                    onClick={() =>
                      void manageRule({
                        action: 'setEnabled',
                        id: rule.id,
                        expectedRevision: rule.revision,
                        enabled: !rule.enabled
                      })
                    }
                  >
                    {rule.enabled ? t('mcp.rules.disable') : t('mcp.rules.enable')}
                  </Button>
                  {rule.hasPreviousVersion && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyId === rule.id}
                      onClick={() =>
                        void manageRule({
                          action: 'rollback',
                          id: rule.id,
                          expectedRevision: rule.revision
                        })
                      }
                    >
                      <RotateCcwIcon className="size-3.5" />
                      {t('mcp.rules.rollback')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busyId === rule.id}
                    onClick={() => {
                      if (window.confirm(t('mcp.rules.confirmDelete'))) {
                        void manageRule({
                          action: 'delete',
                          id: rule.id,
                          expectedRevision: rule.revision
                        })
                      }
                    }}
                  >
                    <Trash2Icon className="size-3.5 text-destructive" />
                    {t('mcp.rules.delete')}
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                <span>{rule.accountIds.length} account(s)</span>
                {rule.conditions.map((cond) => (
                  <code
                    key={`${cond.field}:${cond.operator}:${cond.value}`}
                    className="rounded bg-muted px-1.5 py-0.5"
                  >
                    {cond.field} {cond.operator} "{cond.value}"
                  </code>
                ))}
                {rule.actions.map((act) => (
                  <code
                    key={`${act.type}:${'categoryId' in act ? act.categoryId : ''}`}
                    className="rounded bg-primary/10 px-1.5 py-0.5 text-primary"
                  >
                    {act.type}
                    {'categoryId' in act ? `: ${act.categoryId}` : ''}
                  </code>
                ))}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="space-y-3">
        <div>
          <h2 className="text-base font-semibold">{t('mcp.panels.title')}</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t('mcp.panels.description')}
          </p>
        </div>
        {proposals.length === 0 ? (
          <div className="rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
            {t('mcp.panels.empty')}
          </div>
        ) : (
          proposals.map((item) => (
            <div key={item.id} className="space-y-2 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-sm font-semibold">{item.title}</span>{' '}
                  <span className="text-xs text-muted-foreground">· {item.clientName}</span>
                </div>
                <StatusPill
                  tone={
                    item.status === 'approved'
                      ? 'bg-primary/10 text-primary'
                      : item.status === 'rejected'
                        ? 'bg-destructive/10 text-destructive'
                        : 'bg-amber-500/15 text-amber-700'
                  }
                  label={t(`mcp.panels.status.${item.status}` as never)}
                />
              </div>
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  Spec & synthetic sampleItems ({item.sampleItems.length})
                </summary>
                <pre className="mt-2 max-h-56 overflow-auto rounded border bg-muted/30 p-2 text-[11px] whitespace-pre-wrap break-all">
                  {JSON.stringify(
                    { proposal: item.proposal, sampleItems: item.sampleItems },
                    null,
                    2
                  )}
                </pre>
              </details>
              {item.status === 'pending' && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyId === item.id}
                    onClick={() => void respondProposal(item.id, 'approve')}
                  >
                    {t('mcp.panels.approve')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyId === item.id}
                    onClick={() => void respondProposal(item.id, 'reject')}
                  >
                    {t('mcp.panels.reject')}
                  </Button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  )
}

export function ActivityPanel({
  activity,
  clients,
  onUndo
}: {
  activity: McpActivityView[]
  clients: { id: string; name: string }[]
  onUndo: (undoId: string) => Promise<void>
}): React.JSX.Element {
  const { t, language, errorMessage } = useI18n()
  const [clientFilter, setClientFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [busyUndo, setBusyUndo] = useState<string | null>(null)

  const filtered = activity.filter((item) => {
    if (clientFilter !== 'all' && item.clientId !== clientFilter) return false
    if (statusFilter !== 'all' && item.status !== statusFilter) return false
    return true
  })

  const tone: Record<string, string> = {
    ok: 'bg-primary/10 text-primary',
    denied: 'bg-muted text-muted-foreground',
    awaiting: 'bg-amber-500/15 text-amber-700',
    failed: 'bg-destructive/10 text-destructive',
    unknown: 'bg-amber-500/15 text-amber-700',
    undone: 'bg-muted text-muted-foreground'
  }

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t('mcp.activity.title')}</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t('mcp.activity.description')}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={async () => {
            if (!window.confirm(t('mcp.activity.clearConfirm'))) return
            try {
              await window.api.mcp.clearActivity()
            } catch (error) {
              notify.failed(errorMessage(error))
            }
          }}
        >
          <Trash2Icon className="size-3.5" />
          {t('mcp.activity.clear')}
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          aria-label={t('mcp.activity.filterAllClients')}
          value={clientFilter}
          onChange={(e) => setClientFilter(e.target.value)}
          className={nativeSelectClass}
        >
          <option value="all">{t('mcp.activity.filterAllClients')}</option>
          {clients.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </select>
        <select
          aria-label={t('mcp.activity.filterAllStatuses')}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className={nativeSelectClass}
        >
          <option value="all">{t('mcp.activity.filterAllStatuses')}</option>
          {(['ok', 'awaiting', 'denied', 'failed', 'unknown', 'undone'] as const).map((s) => (
            <option key={s} value={s}>
              {t(`mcp.activity.status.${s}` as never)}
            </option>
          ))}
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
          {t('mcp.activity.empty')}
        </div>
      ) : (
        <div className="divide-y overflow-hidden rounded-xl border bg-card">
          {filtered.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 p-3 text-xs"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill
                    tone={tone[item.status] ?? 'bg-muted'}
                    label={t(`mcp.activity.status.${item.status}` as never)}
                  />
                  <span className="font-medium">{item.clientName}</span>
                  <code className="text-muted-foreground">{item.tool}</code>
                  <span className="text-[11px] text-muted-foreground">
                    {fmtDate(item.at, language, '')}
                  </span>
                </div>
                <p className="break-words text-muted-foreground">{item.summary}</p>
              </div>
              {item.undoable && item.undoId && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyUndo === item.undoId}
                  onClick={async () => {
                    setBusyUndo(item.undoId as string)
                    try {
                      await onUndo(item.undoId as string)
                    } finally {
                      setBusyUndo(null)
                    }
                  }}
                >
                  <RotateCcwIcon className="size-3.5" />
                  {t('common.undo')}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
