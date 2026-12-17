import type { SmartBoardItem } from '@shared/smart-boards'
import { CopyIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'
import { boardDate } from '@/lib/smart-board-display'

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
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {code && <span className="mail-verification-code">{code}</span>}
      {code && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="no-drag size-7"
          aria-label={t('inbox.copyCode')}
          disabled={disabled}
          onClick={() => {
            void window.api.app
              .copyText(code)
              .then(() => toast.success(t('inbox.codeCopied')))
              .catch((error) => toast.error(errorMessage(error)))
          }}
        >
          <CopyIcon />
        </Button>
      )}
      <span className="text-xs text-muted-foreground">
        {expired
          ? t('boards.expired')
          : expiry != null
            ? t('boards.expiresAt', { time: boardDate(language, expiry) })
            : t('boards.expiryUnknown')}
      </span>
    </div>
  )
}
