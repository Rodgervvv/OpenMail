import type { MessageKey } from '@shared/i18n'
import type {
  PermissionCopyKey,
  PermissionPrompt,
  PermissionPromptDecision,
  PermissionSnapshot
} from '@shared/permissions'
import {
  FileTextIcon,
  FolderOpenIcon,
  MailIcon,
  RefreshCwIcon,
  SendIcon,
  SparklesIcon,
  UserPlusIcon,
  UsersIcon
} from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'

type PermissionIcon = React.ComponentType<{
  className?: string
  'aria-hidden'?: boolean | 'true' | 'false'
}>

const COPY_META: Record<PermissionCopyKey, { icon: PermissionIcon; action: MessageKey }> = {
  mail: { icon: MailIcon, action: 'common.continue' },
  mailConnection: { icon: MailIcon, action: 'common.continue' },
  mailNetwork: { icon: MailIcon, action: 'common.continue' },
  mailAccount: { icon: UserPlusIcon, action: 'common.continue' },
  mailSend: { icon: SendIcon, action: 'common.continue' },
  mailUpdate: { icon: RefreshCwIcon, action: 'common.continue' },
  aiSave: { icon: SparklesIcon, action: 'common.continue' },
  aiTest: { icon: SparklesIcon, action: 'common.continue' },
  aiTestNetwork: { icon: SparklesIcon, action: 'common.continue' },
  aiUse: { icon: SparklesIcon, action: 'common.continue' },
  aiUseNetwork: { icon: SparklesIcon, action: 'common.continue' },
  deviceSyncTest: { icon: RefreshCwIcon, action: 'common.continue' },
  deviceSyncSave: { icon: RefreshCwIcon, action: 'common.continue' },
  deviceSyncSync: { icon: RefreshCwIcon, action: 'common.continue' },
  deviceSyncFolder: { icon: FolderOpenIcon, action: 'permissions.chooseFolder' },
  deviceSyncFolderTest: { icon: FolderOpenIcon, action: 'common.continue' },
  deviceSyncFolderSync: { icon: FolderOpenIcon, action: 'common.continue' },
  deviceSyncNetwork: { icon: RefreshCwIcon, action: 'common.continue' },
  contacts: { icon: UsersIcon, action: 'common.continue' },
  logs: { icon: FileTextIcon, action: 'permissions.chooseLocation' }
}

function copyKey(copy: PermissionCopyKey, field: 'title' | 'purpose' | 'denial'): MessageKey {
  return `permissions.copy.${copy}.${field}` as MessageKey
}

function PermissionCenter({
  snapshot
}: {
  snapshot: PermissionSnapshot | null
}): React.JSX.Element | null {
  const { t, errorMessage } = useI18n()
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [respondingId, setRespondingId] = useState<string | null>(null)
  const respondingRef = useRef(false)
  const pending = snapshot?.pending ?? []
  const active =
    pending.find((prompt) => prompt.id === expandedId) ??
    pending.find((prompt) => prompt.mode === 'interactive') ??
    null
  const notice = pending.find((prompt) => prompt.mode === 'background') ?? null

  useEffect(() => {
    if (expandedId && !pending.some((prompt) => prompt.id === expandedId)) {
      setExpandedId(null)
    }
  }, [expandedId, pending])

  async function respond(
    prompt: PermissionPrompt,
    decision: PermissionPromptDecision
  ): Promise<void> {
    if (respondingRef.current) return
    respondingRef.current = true
    setRespondingId(prompt.id)
    try {
      await window.api.permissions.respond(prompt.id, decision)
      if (decision === 'deny') setExpandedId(null)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      respondingRef.current = false
      setRespondingId(null)
    }
  }

  const activeMeta = active ? COPY_META[active.copy] : null
  const noticeMeta = notice ? COPY_META[notice.copy] : null
  const ActiveIcon = activeMeta?.icon
  const NoticeIcon = noticeMeta?.icon
  const responding = active !== null && respondingId === active.id

  return (
    <>
      {notice && noticeMeta && NoticeIcon && active?.id !== notice.id && (
        <div
          role="status"
          aria-live="polite"
          aria-label={t('permissions.noticeAria')}
          className="permission-notice fixed bottom-4 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-2xl bg-popover/95 px-3.5 py-2 text-popover-foreground shadow-lg backdrop-blur"
        >
          <NoticeIcon aria-hidden="true" className="size-4 shrink-0 text-primary" />
          <span className="min-w-0 truncate text-sm font-medium">
            {t(copyKey(notice.copy, 'title'))}
          </span>
          <Button
            type="button"
            size="sm"
            onClick={() => setExpandedId(notice.id)}
            data-permission-notice-action
          >
            {t(noticeMeta.action)}
          </Button>
        </div>
      )}

      <DialogPrimitive.Root
        open={active !== null}
        onOpenChange={(next) => {
          if (!next && active && !respondingRef.current) void respond(active, 'deny')
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-black/25 backdrop-blur-[1px]" />
          {active && activeMeta && ActiveIcon && (
            <DialogPrimitive.Content
              data-permission-dialog={active.kind}
              className="fixed top-1/2 left-1/2 z-[70] w-[min(405px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[18px] bg-popover p-5 text-popover-foreground shadow-2xl outline-none"
              onPointerDownOutside={(event) => event.preventDefault()}
            >
              <div className="mb-3 grid size-9 place-items-center rounded-[10px] bg-primary/10 text-primary">
                <ActiveIcon aria-hidden="true" className="size-5" />
              </div>
              <DialogPrimitive.Title className="text-[19px] leading-tight font-semibold">
                {t(copyKey(active.copy, 'title'))}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description asChild>
                <dl className="mt-2.5 grid gap-1.5">
                  <div className="grid grid-cols-[4.8em_minmax(0,1fr)] items-baseline gap-2">
                    <dt className="text-xs whitespace-nowrap text-muted-foreground">
                      {t('permissions.purposeLabel')}
                    </dt>
                    <dd className="text-[13px] leading-normal">
                      {t(copyKey(active.copy, 'purpose'))}
                    </dd>
                  </div>
                  <div className="grid grid-cols-[4.8em_minmax(0,1fr)] items-baseline gap-2">
                    <dt className="text-xs whitespace-nowrap text-muted-foreground">
                      {t('permissions.denialLabel')}
                    </dt>
                    <dd className="text-[13px] leading-normal">
                      {t(copyKey(active.copy, 'denial'))}
                    </dd>
                  </div>
                </dl>
              </DialogPrimitive.Description>
              <div className="mt-4 flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={responding}
                  onClick={() => void respond(active, 'deny')}
                  data-permission-cancel
                >
                  {t('permissions.notNow')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={responding}
                  onClick={() => void respond(active, 'allow')}
                  data-permission-continue
                >
                  {responding ? t('permissions.continuing') : t(activeMeta.action)}
                </Button>
              </div>
            </DialogPrimitive.Content>
          )}
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  )
}

export function PermissionProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<PermissionSnapshot | null>(null)

  useEffect(() => {
    let active = true
    const accept = (next: PermissionSnapshot): void => {
      if (!active) return
      setSnapshot((current) => (!current || next.revision >= current.revision ? next : current))
    }
    const off = window.api.permissions.onChanged((next) => {
      accept(next)
    })
    window.api.permissions.getSnapshot().then(accept).catch(console.error)
    return () => {
      active = false
      off()
    }
  }, [])

  return (
    <>
      {children}
      <PermissionCenter snapshot={snapshot} />
    </>
  )
}
