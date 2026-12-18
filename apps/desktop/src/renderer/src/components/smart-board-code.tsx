import type { SmartBoardItem } from '@shared/smart-boards'
import { CopyIcon } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'
import { boardDate } from '@/lib/smart-board-display'
import { cn } from '@/lib/utils'

export function VerificationCodeBox({
  code,
  disabled = false,
  onCopy,
  className
}: {
  code: string
  disabled?: boolean
  onCopy?: () => Promise<void> | void
  className?: string
}): React.JSX.Element {
  const { t, errorMessage } = useI18n()

  async function copy(event: React.MouseEvent<HTMLButtonElement>): Promise<void> {
    event.stopPropagation()
    if (disabled) return
    try {
      if (onCopy) {
        await onCopy()
      } else {
        await window.api.app.copyText(code)
        notify.completed(t('inbox.codeCopied'))
      }
    } catch (error) {
      notify.failed(errorMessage(error))
    }
  }

  return (
    <div className={cn('verification-code-box no-drag', className)}>
      <span className="verification-code-value">{code}</span>
      <button
        type="button"
        className="verification-code-copy"
        aria-label={t('inbox.copyCode')}
        title={t('inbox.copyCode')}
        disabled={disabled}
        onClick={(event) => void copy(event)}
      >
        <CopyIcon aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  )
}

export function SmartBoardCode({
  item,
  disabled = false
}: {
  item: SmartBoardItem
  disabled?: boolean
}): React.JSX.Element {
  const { t, language, errorMessage } = useI18n()
  const { verification, message } = item
  const code = message.verificationCode
  const expiry = verification?.expiresAt
  const expired = expiry != null && expiry <= Date.now()

  async function copyCode(): Promise<void> {
    if (!code) return
    await window.api.app.copyText(code)
    notify.completed(t('inbox.codeCopied'))
    if (message.folder === 'inbox' && !message.seen) {
      void window.api.messages
        .setSeen(message.accountId, message.uid, true, message.folder, true)
        .catch((error) => notify.failed(errorMessage(error)))
    }
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {code && <VerificationCodeBox code={code} disabled={disabled} onCopy={copyCode} />}
      {expiry != null && (
        <span className="text-xs text-muted-foreground">
          {expired
            ? t('boards.expired')
            : t('boards.expiresAt', { time: boardDate(language, expiry) })}
        </span>
      )}
    </div>
  )
}
