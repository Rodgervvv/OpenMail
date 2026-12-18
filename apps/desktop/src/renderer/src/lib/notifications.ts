import { type ExternalToast, toast } from 'sonner'

type NotificationMessage = Parameters<typeof toast>[0]

/**
 * The bottom-right toast is semantic feedback:
 * - completed: a direct user action finished successfully (green)
 * - info: a passive event or state change worth knowing (blue)
 * - attention: the user needs to choose, correct, or grant something (amber)
 * - failed: a requested operation did not finish (red)
 */
export const notify = {
  completed(message: NotificationMessage, options?: ExternalToast): string | number {
    return toast.success(message, options)
  },
  info(message: NotificationMessage, options?: ExternalToast): string | number {
    return toast.info(message, options)
  },
  attention(message: NotificationMessage, options?: ExternalToast): string | number {
    return toast.warning(message, options)
  },
  failed(message: NotificationMessage, options?: ExternalToast): string | number {
    return toast.error(message, options)
  }
}

export function dismissNotification(id?: string | number): string | number {
  return toast.dismiss(id)
}
