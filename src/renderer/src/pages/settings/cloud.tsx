import type { CloudConfig } from '@shared/settings'
import { CheckIcon, CloudIcon, Loader2Icon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useI18n } from '@/lib/i18n'

type AsyncState = 'idle' | 'loading' | 'error' | 'success'

export function SettingsCloudPage(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [cloud, setCloud] = useState<CloudConfig | null>(null)
  const [databaseUrl, setDatabaseUrl] = useState('')
  const [authToken, setAuthToken] = useState('')

  const [testState, setTestState] = useState<AsyncState>('idle')
  const [testMessage, setTestMessage] = useState<string | null>(null)

  const [connectState, setConnectState] = useState<AsyncState>('idle')
  const [connectError, setConnectError] = useState<string | null>(null)

  const [syncState, setSyncState] = useState<AsyncState>('idle')

  const [historyState, setHistoryState] = useState<AsyncState>('idle')
  const [historyMessage, setHistoryMessage] = useState<string | null>(null)

  useEffect(() => {
    window.api.cloud.get().then((current) => {
      setCloud(current)
      setDatabaseUrl(current.databaseUrl)
    })
  }, [])

  const canSubmit = databaseUrl.trim().length > 0 && authToken.trim().length > 0

  async function handleTest(): Promise<void> {
    if (!canSubmit) return
    setTestState('loading')
    setTestMessage(null)
    try {
      await window.api.cloud.test({
        databaseUrl: databaseUrl.trim(),
        authToken: authToken.trim()
      })
      setTestState('success')
      setTestMessage(t('cloud.connectionOk'))
    } catch (err) {
      setTestState('error')
      setTestMessage(errorMessage(err))
    }
  }

  async function handleConnect(): Promise<void> {
    if (!canSubmit) return
    setConnectState('loading')
    setConnectError(null)
    try {
      const next = await window.api.cloud.configure({
        databaseUrl: databaseUrl.trim(),
        authToken: authToken.trim()
      })
      setCloud(next)
      setAuthToken('')
      setConnectState('success')
    } catch (err) {
      setConnectError(errorMessage(err))
      setConnectState('error')
    }
  }

  async function handleSyncNow(): Promise<void> {
    setSyncState('loading')
    try {
      const next = await window.api.cloud.syncNow()
      setCloud(next)
      setSyncState('success')
    } catch {
      setSyncState('error')
    }
  }

  async function handleDisconnect(): Promise<void> {
    const next = await window.api.cloud.disconnect()
    setCloud(next)
    setAuthToken('')
  }

  async function handleListenOnlyChange(enabled: boolean): Promise<void> {
    const next = await window.api.cloud.setListenOnly(enabled)
    setCloud(next)
  }

  async function handlePushHistory(): Promise<void> {
    setHistoryState('loading')
    setHistoryMessage(null)
    try {
      const count = await window.api.cloud.pushHistory()
      setHistoryState('success')
      setHistoryMessage(
        count === 0 ? t('cloud.nothingToUpload') : t('cloud.historyUploaded', { count })
      )
    } catch (err) {
      setHistoryState('error')
      setHistoryMessage(errorMessage(err))
    }
  }

  const isConnected = Boolean(cloud?.enabled && cloud.hasToken)
  const lastSyncedLabel = cloud?.lastSyncedAt
    ? new Date(cloud.lastSyncedAt).toLocaleString()
    : t('common.never')

  return (
    <section className="space-y-8">
      <div>
        <h2 className="text-base font-semibold">{t('cloud.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('cloud.description')}</p>
      </div>

      {isConnected && (
        <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
          <div className="flex items-center gap-2 font-medium">
            <CloudIcon className="size-4" />
            {t('cloud.connected')}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            <code className="font-mono">{cloud?.databaseUrl}</code> ·{' '}
            {t('cloud.lastSynced', {
              when: lastSyncedLabel
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={handleSyncNow}
              disabled={syncState === 'loading'}
            >
              {syncState === 'loading' && <Loader2Icon className="animate-spin" />}
              {t('cloud.syncNow')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={handlePushHistory}
              disabled={historyState === 'loading'}
            >
              {historyState === 'loading' && <Loader2Icon className="animate-spin" />}
              {t('cloud.uploadHistory')}
            </Button>
            <Button size="sm" variant="ghost" onClick={handleDisconnect}>
              {t('cloud.disconnect')}
            </Button>
          </div>
          {historyMessage && (
            <p
              className={
                historyState === 'error'
                  ? 'mt-2 text-xs text-destructive'
                  : 'mt-2 text-xs text-muted-foreground'
              }
            >
              {historyMessage}
            </p>
          )}

          <Label
            htmlFor="listenOnly"
            className="mt-4 flex cursor-pointer items-start gap-3 border-t pt-3"
          >
            <input
              id="listenOnly"
              type="checkbox"
              checked={cloud?.listenOnly ?? false}
              onChange={(e) => handleListenOnlyChange(e.target.checked)}
              className="mt-0.5 size-4 rounded border-input"
            />
            <span className="space-y-0.5">
              <span className="block text-sm font-medium">{t('cloud.listenOnly')}</span>
              <span className="block text-xs font-normal text-muted-foreground">
                {t('cloud.listenOnlyHint')}
              </span>
            </span>
          </Label>
        </div>
      )}

      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="databaseUrl">{t('cloud.databaseUrl')}</Label>
          <Input
            id="databaseUrl"
            value={databaseUrl}
            onChange={(e) => setDatabaseUrl(e.target.value)}
            placeholder="https://my-db-user.turso.io"
          />
          <p className="text-xs text-muted-foreground">
            {t('cloud.databaseUrlHintPrefix')}{' '}
            <a href="https://turso.tech" target="_blank" rel="noreferrer" className="underline">
              turso.tech
            </a>{' '}
            {t('cloud.databaseUrlHintSuffix')}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="authToken">{t('cloud.authToken')}</Label>
          <Input
            id="authToken"
            type="password"
            value={authToken}
            onChange={(e) => setAuthToken(e.target.value)}
            placeholder={isConnected ? t('cloud.keepToken') : t('cloud.bearerToken')}
          />
          <p className="text-xs text-muted-foreground">{t('cloud.authTokenHint')}</p>
        </div>

        <div className="flex items-center gap-3">
          <Button variant="outline" onClick={handleTest} disabled={!canSubmit}>
            {testState === 'loading' && <Loader2Icon className="animate-spin" />}
            {t('cloud.testConnection')}
          </Button>
          <Button onClick={handleConnect} disabled={!canSubmit || connectState === 'loading'}>
            {connectState === 'loading' && <Loader2Icon className="animate-spin" />}
            {isConnected ? t('cloud.updateCredentials') : t('cloud.connectAndSync')}
          </Button>
          {testState === 'success' && (
            <span className="flex items-center gap-1 text-xs text-emerald-600">
              <CheckIcon className="size-3.5" />
              {testMessage}
            </span>
          )}
          {testState === 'error' && testMessage && (
            <span className="text-xs text-destructive">{testMessage}</span>
          )}
          {connectState === 'success' && (
            <span className="flex items-center gap-1 text-xs text-emerald-600">
              <CheckIcon className="size-3.5" />
              {t('cloud.synced')}
            </span>
          )}
          {connectError && <span className="text-xs text-destructive">{connectError}</span>}
        </div>
      </div>
    </section>
  )
}
