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
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { APP_ICON_SOURCES } from '@/lib/app-icons'
import { type TFunction, useI18n } from '@/lib/i18n'
import { useTheme } from '@/lib/theme'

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
  const { iconStyle } = useTheme()
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle' })
  const [manualError, setManualError] = useState<string | null>(null)
  const [exporting, setExporting] = useState<'choosing' | 'writing' | null>(null)
  const exportOperation = useRef<string | null>(null)
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [installing, setInstalling] = useState(false)

  useEffect(() => {
    window.api.app.info().then(setInfo)
    window.api.app.getUpdateState().then(setUpdateState)
    const offUpdate = window.api.app.onUpdateState((next) => {
      setUpdateState(next)
      if (next.status !== 'downloaded') setInstalling(false)
    })
    const offLogs = window.api.app.onLogsWriting((operation) => {
      if (operation === exportOperation.current) setExporting('writing')
    })
    return () => {
      offUpdate()
      offLogs()
    }
  }, [])

  useEffect(() => {
    if (!installing) return
    const timer = window.setTimeout(() => setInstalling(false), 12_000)
    return () => window.clearTimeout(timer)
  }, [installing])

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
    setManualError(null)
    const willRestart = updateState.status === 'downloaded' && !updateState.manualInstall
    setInstalling(willRestart)
    window.api.app.quitAndInstall().catch((error) => {
      setManualError(errorMessage(error))
      setInstalling(false)
    })
  }

  function handleOpen(url: string): void {
    window.api.app.openExternal(url).catch(() => {
      // Ignore — nothing actionable for the user.
    })
  }

  async function handleExportLogs(): Promise<void> {
    if (exportOperation.current) return
    const operation = crypto.randomUUID()
    exportOperation.current = operation
    setExportStatus(null)
    setExporting('choosing')
    try {
      const result = await window.api.app.exportLogs(operation)
      if (result.saved) {
        setExportStatus(t('about.logsSaved'))
      }
    } catch (err) {
      setExportStatus(t('about.logsExportFailed', { error: errorMessage(err) }))
    } finally {
      exportOperation.current = null
      setExporting(null)
    }
  }

  const homepage = info?.homepage ?? 'https://github.com/Rodgervvv/OpenMail'
  const status = statusLabel(t, language, updateState)

  return (
    <section className="space-y-8">
      <div className="flex items-start gap-4">
        <img
          src={APP_ICON_SOURCES[iconStyle]}
          alt=""
          className="size-14 shrink-0 object-contain"
          draggable={false}
        />
        <div>
          <h2 className="text-base font-semibold">{t('about.title')}</h2>
          <p className="text-sm text-muted-foreground">
            {t('about.descriptionPrefix')}{' '}
            <button
              type="button"
              onClick={() => handleOpen('https://github.com/Rodgervvv/OpenMail')}
              className="font-medium text-foreground underline-offset-2 hover:underline"
            >
              Rodger
            </button>
            {t('about.descriptionSuffix')}
          </p>
        </div>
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
            disabled={isBusy || installing}
          >
            {updateState.status === 'checking' || installing ? (
              <Loader2Icon className="motion-safe:animate-spin" />
            ) : updateState.status === 'downloading' || updateState.status === 'available' ? (
              <DownloadIcon />
            ) : (
              <RefreshCwIcon />
            )}
            {installing
              ? t('nav.restarting')
              : updateState.status === 'downloaded'
                ? updateState.manualInstall
                  ? t('about.openDownloadedUpdate')
                  : t('about.installOnQuit')
                : t('about.checkForUpdates')}
          </Button>
        </div>
        {status && (
          <p role="status" className="text-xs text-muted-foreground">
            {status}
          </p>
        )}
        {manualError && (
          <p role="alert" className="text-xs text-destructive">
            {manualError}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <div className="text-sm font-medium">{t('about.troubleshooting')}</div>
        <p className="text-xs text-muted-foreground">{t('about.troubleshootingDescription')}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleExportLogs}
          disabled={exporting !== null}
        >
          {exporting ? <Loader2Icon className="motion-safe:animate-spin" /> : <FileTextIcon />}
          {t(
            exporting === 'choosing'
              ? 'about.choosingLogLocation'
              : exporting === 'writing'
                ? 'about.writingLogs'
                : 'about.exportLogs'
          )}
        </Button>
        {exportStatus && (
          <p role="status" className="text-xs text-muted-foreground">
            {exportStatus}
          </p>
        )}
      </div>
    </section>
  )
}
