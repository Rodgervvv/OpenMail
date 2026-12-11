import { type ConcreteLanguage, localizeErrorMessage } from '@shared/i18n'
import type { AppInfo, UpdateState } from '@shared/settings'
import {
  DownloadIcon,
  ExternalLinkIcon,
  FileTextIcon,
  GithubIcon,
  Loader2Icon,
  RefreshCwIcon
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { type TFunction, useI18n } from '@/lib/i18n'

function statusLabel(t: TFunction, language: ConcreteLanguage, state: UpdateState): string {
  switch (state.status) {
    case 'idle':
      return ''
    case 'dev':
      // The main process may send raw prose (localizable, `%i18n:`-tagged or
      // plain); anything else falls back to the packaged-builds hint.
      return state.message ? localizeErrorMessage(language, state.message) : t('about.updateDev')
    case 'checking':
      return t('about.updateChecking')
    case 'not-available':
      return t('about.updateLatest')
    case 'available':
      return state.version
        ? t('about.updateAvailableVersion', { version: state.version })
        : t('about.updateAvailable')
    case 'downloading': {
      if (typeof state.progress === 'number') {
        return t('about.updateDownloadingPercent', { percent: Math.round(state.progress * 100) })
      }
      return t('about.updateDownloading')
    }
    case 'downloaded':
      if (state.manualInstall) {
        return state.version
          ? t('about.updateDownloadedManualVersion', { version: state.version })
          : t('about.updateDownloadedManual')
      }
      return state.version
        ? t('about.updateDownloadedVersion', { version: state.version })
        : t('about.updateDownloaded')
    case 'error':
      return state.message
        ? t('about.updateErrorWith', { message: localizeErrorMessage(language, state.message) })
        : t('about.updateError')
  }
}

export function SettingsAboutPage(): React.JSX.Element {
  const { t, language, errorMessage } = useI18n()
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle' })
  const [manualError, setManualError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportStatus, setExportStatus] = useState<string | null>(null)

  useEffect(() => {
    window.api.app.info().then(setInfo)
    window.api.app.getUpdateState().then(setUpdateState)
    const off = window.api.app.onUpdateState(setUpdateState)
    return off
  }, [])

  const isBusy =
    updateState.status === 'checking' ||
    updateState.status === 'downloading' ||
    updateState.status === 'available'

  async function handleCheck(): Promise<void> {
    setManualError(null)
    try {
      const next = await window.api.app.checkForUpdates()
      setUpdateState(next)
    } catch (err) {
      setManualError(errorMessage(err))
    }
  }

  function handleInstall(): void {
    window.api.app.quitAndInstall().catch(() => {
      // Ignore — nothing actionable for the user.
    })
  }

  function handleOpen(url: string): void {
    window.api.app.openExternal(url).catch(() => {
      // Ignore — nothing actionable for the user.
    })
  }

  async function handleExportLogs(): Promise<void> {
    setExportStatus(null)
    setExporting(true)
    try {
      const result = await window.api.app.exportLogs()
      if (result.saved) {
        setExportStatus(t('about.logsSaved'))
      }
    } catch (err) {
      setExportStatus(t('about.logsExportFailed', { error: errorMessage(err) }))
    } finally {
      setExporting(false)
    }
  }

  const homepage = info?.homepage ?? 'https://github.com/Rodgervvv/OpenMail'
  const status = statusLabel(t, language, updateState)

  return (
    <section className="space-y-8">
      <div>
        <h2 className="text-base font-semibold">{t('about.title')}</h2>
        <p className="text-sm text-muted-foreground">
          {t('about.descriptionPrefix')}{' '}
          <button
            type="button"
            onClick={() => handleOpen('https://github.com/Rodgervvv/OpenMail')}
            className="font-medium text-foreground underline-offset-2 hover:underline"
          >
            Nicolás López
          </button>
          {t('about.descriptionSuffix')}
        </p>
      </div>

      <div className="space-y-2">
        <div className="text-sm font-medium">{t('about.sourceCode')}</div>
        <Button type="button" variant="outline" size="sm" onClick={() => handleOpen(homepage)}>
          <GithubIcon />
          {t('about.viewOnGitHub')}
          <ExternalLinkIcon className="size-3.5 opacity-60" />
        </Button>
      </div>

      <div className="space-y-2">
        <div className="text-sm font-medium">{t('about.version')}</div>
        <div className="flex flex-wrap items-center gap-3">
          <code className="rounded-md border bg-muted/40 px-2 py-1 font-mono text-xs">
            {info?.version ?? '…'}
          </code>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={updateState.status === 'downloaded' ? handleInstall : handleCheck}
            disabled={isBusy}
          >
            {updateState.status === 'checking' ? (
              <Loader2Icon className="animate-spin" />
            ) : updateState.status === 'downloading' || updateState.status === 'available' ? (
              <DownloadIcon />
            ) : (
              <RefreshCwIcon />
            )}
            {updateState.status === 'downloaded'
              ? updateState.manualInstall
                ? t('about.openDownloadedUpdate')
                : t('about.checkAgain')
              : t('about.checkForUpdates')}
          </Button>
        </div>
        {status && <p className="text-xs text-muted-foreground">{status}</p>}
        {manualError && <p className="text-xs text-destructive">{manualError}</p>}
      </div>

      <div className="space-y-2">
        <div className="text-sm font-medium">{t('about.troubleshooting')}</div>
        <p className="text-xs text-muted-foreground">{t('about.troubleshootingDescription')}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleExportLogs}
          disabled={exporting}
        >
          {exporting ? <Loader2Icon className="animate-spin" /> : <FileTextIcon />}
          {t('about.exportLogs')}
        </Button>
        {exportStatus && <p className="text-xs text-muted-foreground">{exportStatus}</p>}
      </div>
    </section>
  )
}
