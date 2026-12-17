import type { MessageKey } from '@shared/i18n'
import {
  ARCHIVE_RETENTION_MS,
  COMPLETED_CACHE_RETENTION_MS,
  DEVICE_SYNC_DIRECTORY,
  type DeviceSyncConfig,
  type DeviceSyncSetup,
  type DeviceSyncTransport,
  type FolderSetup,
  type LibsqlSetup,
  POLL_DEFAULT_MINUTES,
  POLL_MAX_MINUTES,
  POLL_MIN_MINUTES,
  type UiSettings,
  type WebDavPreset,
  type WebDavSetup
} from '@shared/settings'
import {
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  FolderIcon,
  GlobeIcon,
  Loader2Icon,
  LockIcon,
  MonitorSmartphoneIcon,
  RefreshCwIcon,
  ShieldCheckIcon
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const POLL_PRESETS = [{ minutes: 5 }, { minutes: 15 }, { minutes: 30 }, { minutes: 60 }]

const ARCHIVE_RETENTION_DAYS = Math.round(ARCHIVE_RETENTION_MS / (24 * 60 * 60 * 1000))
const COMPLETED_RETENTION_DAYS = Math.round(COMPLETED_CACHE_RETENTION_MS / (24 * 60 * 60 * 1000))

type SaveState = 'idle' | 'loading' | 'error'
type AsyncState = 'idle' | 'loading' | 'error' | 'success'

/** Convert an epoch ms to the YYYY-MM-DD local date string for <input type="date">. */
function msToDateInput(ms: number): string {
  const d = new Date(ms)
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** Parse a YYYY-MM-DD string as local midnight. Returns NaN if malformed. */
function dateInputToMs(value: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return Number.NaN
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const d = new Date(year, month, day, 0, 0, 0, 0)
  return d.getTime()
}

function todayMidnightMs(): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

type MethodCard = {
  transport: DeviceSyncTransport
  titleKey: MessageKey
  hintKey: MessageKey
  icon: React.ComponentType<{ className?: string }>
  recommended?: boolean
}

const METHODS: MethodCard[] = [
  {
    transport: 'webdav',
    titleKey: 'deviceSync.methodJianguoyun',
    hintKey: 'deviceSync.methodJianguoyunHint',
    icon: CloudIcon,
    recommended: true
  },
  {
    transport: 'webdav',
    titleKey: 'deviceSync.methodWebdav',
    hintKey: 'deviceSync.methodWebdavHint',
    icon: GlobeIcon
  },
  {
    transport: 'folder',
    titleKey: 'deviceSync.methodFolder',
    hintKey: 'deviceSync.methodFolderHint',
    icon: FolderIcon
  },
  {
    transport: 'libsql',
    titleKey: 'deviceSync.methodLibsql',
    hintKey: 'deviceSync.methodLibsqlHint',
    icon: ShieldCheckIcon
  }
]

/** Which setup form a method card opens. */
type MethodKind = 'jianguoyun' | 'webdav' | 'folder' | 'libsql'

function methodKind(card: MethodCard, index: number): MethodKind {
  if (card.transport === 'webdav') return index === 0 ? 'jianguoyun' : 'webdav'
  return card.transport === 'folder' ? 'folder' : 'libsql'
}

const JIANGUOYUN_URL = 'https://dav.jianguoyun.com/dav/'

// ---------------------------------------------------------------------------
// Cross-device sync section
// ---------------------------------------------------------------------------

function transportLabel(t: DeviceSyncTransport | null): MessageKey {
  if (t === 'folder') return 'deviceSync.transportFolder'
  if (t === 'libsql') return 'deviceSync.transportLibsql'
  return 'deviceSync.transportWebdav'
}

function SetupWizard({
  existing,
  onDone,
  onCancel
}: {
  existing: DeviceSyncConfig | null
  onDone: (config: DeviceSyncConfig) => void
  onCancel: () => void
}): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const initialKind: MethodKind | null = existing?.transport
    ? existing.transport === 'folder'
      ? 'folder'
      : existing.transport === 'libsql'
        ? 'libsql'
        : existing.webdav?.preset === 'jianguoyun'
          ? 'jianguoyun'
          : 'webdav'
    : null
  const [kind, setKind] = useState<MethodKind | null>(initialKind)
  const [url, setUrl] = useState(existing?.webdav?.url ?? JIANGUOYUN_URL)
  const [username, setUsername] = useState(existing?.webdav?.username ?? '')
  const [password, setPassword] = useState('')
  const [directory, setDirectory] = useState(existing?.webdav?.directory ?? DEVICE_SYNC_DIRECTORY)
  const [allowSelfSigned, setAllowSelfSigned] = useState(existing?.webdav?.allowSelfSigned ?? false)
  const [folderPath, setFolderPath] = useState(existing?.folder?.path ?? '')
  const [databaseUrl, setDatabaseUrl] = useState(existing?.libsql?.databaseUrl ?? '')
  const [authToken, setAuthToken] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const keepsStoredPassword = Boolean(existing?.webdav?.hasPassword)
  const keepsStoredToken = Boolean(existing?.libsql?.hasToken)
  const keepsStoredPassphrase = Boolean(existing?.hasPassphrase)
  const [testState, setTestState] = useState<AsyncState>('idle')
  const [testMessage, setTestMessage] = useState<string | null>(null)
  const [connectState, setConnectState] = useState<AsyncState>('idle')
  const [connectError, setConnectError] = useState<string | null>(null)
  const hasPassphrase = passphrase.trim().length >= 8 || keepsStoredPassphrase
  function buildSetup(): DeviceSyncSetup | null {
    if (!kind) return null
    if (kind === 'folder') {
      const setup: FolderSetup = { path: folderPath.trim() }
      return { transport: 'folder', folder: setup, passphrase: passphrase.trim() }
    }
    if (kind === 'libsql') {
      const setup: LibsqlSetup = { databaseUrl: databaseUrl.trim() }
      if (authToken.trim()) setup.authToken = authToken.trim()
      return { transport: 'libsql', libsql: setup, passphrase: passphrase.trim() }
    }
    const setup: WebDavSetup = {
      preset: (kind === 'jianguoyun' ? 'jianguoyun' : 'custom') as WebDavPreset,
      url: url.trim(),
      username: username.trim(),
      directory: directory.trim() || DEVICE_SYNC_DIRECTORY,
      allowSelfSigned
    }
    if (password.trim()) setup.password = password.trim()
    return { transport: 'webdav', webdav: setup, passphrase: passphrase.trim() }
  }

  const canSubmit = (() => {
    if (!kind) return false
    if (kind === 'folder') return folderPath.trim().length > 0 && hasPassphrase
    if (kind === 'libsql') {
      return databaseUrl.trim().length > 0 && (authToken.trim().length > 0 || keepsStoredToken)
    }
    return (
      url.trim().length > 0 &&
      username.trim().length > 0 &&
      (password.trim().length > 0 || keepsStoredPassword) &&
      hasPassphrase
    )
  })()

  async function handleTest(): Promise<void> {
    const setup = buildSetup()
    if (!setup) return
    setTestState('loading')
    setTestMessage(null)
    try {
      await window.api.deviceSync.test(setup)
      setTestState('success')
      setTestMessage(t('deviceSync.connectionOk'))
    } catch (err) {
      setTestState('error')
      setTestMessage(errorMessage(err))
    }
  }

  async function handleConnect(): Promise<void> {
    const setup = buildSetup()
    if (!setup) return
    setConnectState('loading')
    setConnectError(null)
    try {
      const config = await window.api.deviceSync.configure(setup)
      setConnectState('success')
      onDone(config)
    } catch (err) {
      setConnectError(errorMessage(err))
      setConnectState('error')
    }
  }

  async function handlePickFolder(): Promise<void> {
    const picked = await window.api.deviceSync.pickFolder()
    if (picked) setFolderPath(picked)
  }

  return (
    <div className="space-y-6 rounded-lg border border-border p-4">
      <div>
        <h3 className="text-sm font-semibold">{t('deviceSync.setupTitle')}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{t('deviceSync.setupDescription')}</p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        {METHODS.map((card, index) => {
          const cardKind = methodKind(card, index)
          const active = kind === cardKind
          return (
            <button
              key={`${card.transport}-${card.titleKey}`}
              type="button"
              onClick={() => {
                setKind(cardKind)
                setTestState('idle')
                setConnectState('idle')
                if (cardKind === 'jianguoyun') setUrl(JIANGUOYUN_URL)
                if (cardKind === 'webdav' && url === JIANGUOYUN_URL) setUrl('')
              }}
              className={cn(
                'flex items-start gap-3 rounded-md border p-3 text-left transition-colors',
                active
                  ? 'border-primary bg-primary/5'
                  : 'border-border hover:border-primary/50 hover:bg-muted/40'
              )}
            >
              <card.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  {t(card.titleKey)}
                  {card.recommended && (
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                      {t('deviceSync.recommended')}
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {t(card.hintKey)}
                </span>
              </span>
            </button>
          )
        })}
      </div>

      {kind === 'jianguoyun' && (
        <p className="rounded-md bg-muted/50 p-2.5 text-xs leading-relaxed text-muted-foreground">
          {t('deviceSync.jianguoyunGuide')}
        </p>
      )}

      {(kind === 'jianguoyun' || kind === 'webdav') && (
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="webdavUrl">{t('deviceSync.serverUrl')}</Label>
            <Input
              id="webdavUrl"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={JIANGUOYUN_URL}
              disabled={kind === 'jianguoyun'}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="webdavUser">{t('deviceSync.username')}</Label>
            <Input
              id="webdavUser"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="you@example.com"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="webdavPassword">{t('deviceSync.appPassword')}</Label>
            <Input
              id="webdavPassword"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={keepsStoredPassword ? t('deviceSync.keepPassword') : undefined}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="webdavDir">{t('deviceSync.directory')}</Label>
            <Input
              id="webdavDir"
              value={directory}
              onChange={(e) => setDirectory(e.target.value)}
              className="w-56"
            />
            <p className="text-xs text-muted-foreground">{t('deviceSync.directoryHint')}</p>
          </div>
          {kind === 'webdav' && (
            <Label htmlFor="selfSigned" className="flex cursor-pointer items-start gap-2">
              <input
                id="selfSigned"
                type="checkbox"
                checked={allowSelfSigned}
                onChange={(e) => setAllowSelfSigned(e.target.checked)}
                className="mt-0.5 size-4 rounded border-input"
              />
              <span className="text-sm">{t('deviceSync.allowSelfSigned')}</span>
            </Label>
          )}
        </div>
      )}

      {kind === 'folder' && (
        <div className="space-y-2">
          <Label htmlFor="folderPath">{t('deviceSync.folderPath')}</Label>
          <div className="flex items-center gap-2">
            <Input
              id="folderPath"
              value={folderPath}
              onChange={(e) => setFolderPath(e.target.value)}
              placeholder="/Users/you/OneDrive/OpenMail"
            />
            <Button type="button" variant="outline" onClick={handlePickFolder}>
              {t('deviceSync.chooseFolder')}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('deviceSync.folderHint')}</p>
        </div>
      )}

      {kind === 'libsql' && (
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="libsqlUrl">{t('deviceSync.databaseUrl')}</Label>
            <Input
              id="libsqlUrl"
              value={databaseUrl}
              onChange={(e) => setDatabaseUrl(e.target.value)}
              placeholder="https://my-db-user.turso.io"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="libsqlToken">{t('deviceSync.authToken')}</Label>
            <Input
              id="libsqlToken"
              type="password"
              value={authToken}
              onChange={(e) => setAuthToken(e.target.value)}
              placeholder={keepsStoredToken ? t('deviceSync.keepToken') : undefined}
            />
            <p className="text-xs text-muted-foreground">{t('deviceSync.libsqlHint')}</p>
          </div>
        </div>
      )}

      {kind && kind !== 'libsql' && (
        <div className="space-y-2">
          <Label htmlFor="passphrase">{t('deviceSync.passphrase')}</Label>
          <Input
            id="passphrase"
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder={keepsStoredPassphrase ? t('deviceSync.passphraseKeep') : undefined}
          />
          <p className="text-xs text-muted-foreground">{t('deviceSync.passphraseHint')}</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        <Button
          variant="outline"
          onClick={handleTest}
          disabled={!canSubmit || testState === 'loading'}
        >
          {testState === 'loading' && <Loader2Icon className="animate-spin" />}
          {t('deviceSync.testConnection')}
        </Button>
        <Button onClick={handleConnect} disabled={!canSubmit || connectState === 'loading'}>
          {connectState === 'loading' && <Loader2Icon className="animate-spin" />}
          {t('deviceSync.connect')}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        {testState === 'success' && testMessage && (
          <span className="flex items-center gap-1 text-xs text-emerald-600">
            <CheckIcon className="size-3.5" />
            {testMessage}
          </span>
        )}
        {testState === 'error' && testMessage && (
          <span className="max-w-full text-xs text-destructive">{testMessage}</span>
        )}
        {connectState === 'error' && connectError && (
          <span className="max-w-full text-xs text-destructive">{connectError}</span>
        )}
      </div>
    </div>
  )
}

export function SettingsSyncPage(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [settings, setSettings] = useState<UiSettings | null>(null)
  const [syncFromDate, setSyncFromDate] = useState<string>('')
  const [pollMinutes, setPollMinutes] = useState<string>(String(POLL_DEFAULT_MINUTES))
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedFlash, setSavedFlash] = useState(false)
  const [loadRemoteImages, setLoadRemoteImages] = useState(true)

  const [deviceSync, setDeviceSync] = useState<DeviceSyncConfig | null>(null)
  const [showSetup, setShowSetup] = useState(false)
  const [syncNowState, setSyncNowState] = useState<AsyncState>('idle')
  const [deviceBusy, setDeviceBusy] = useState(false)
  const [deviceNameDraft, setDeviceNameDraft] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)

  useEffect(() => {
    window.api.settings.get().then((current) => {
      setSettings(current)
      setSyncFromDate(msToDateInput(current.syncFromMs))
      setPollMinutes(String(current.pollIntervalMinutes))
      setLoadRemoteImages(current.loadRemoteImages)
    })
    window.api.deviceSync.get().then((current) => {
      setDeviceSync(current)
      setDeviceNameDraft(current.deviceName)
    })
    // Background rounds (60s tick, AI pushes) refresh this page live.
    return window.api.deviceSync.onChanged((current) => {
      setDeviceSync(current)
    })
  }, [])

  const parsedPoll = Number(pollMinutes)
  const parsedSyncFromMs = useMemo(() => dateInputToMs(syncFromDate), [syncFromDate])
  const todayMidnight = useMemo(() => todayMidnightMs(), [])
  const isSyncFromValid =
    Number.isFinite(parsedSyncFromMs) && parsedSyncFromMs >= 0 && parsedSyncFromMs <= todayMidnight
  const isPollValid =
    Number.isFinite(parsedPoll) && parsedPoll >= POLL_MIN_MINUTES && parsedPoll <= POLL_MAX_MINUTES

  const syncFromChanged = settings && parsedSyncFromMs !== settings.syncFromMs
  const pollChanged = settings && Math.round(parsedPoll) !== settings.pollIntervalMinutes
  const remoteImagesChanged = settings && loadRemoteImages !== settings.loadRemoteImages
  const canSave =
    isSyncFromValid && isPollValid && (syncFromChanged || pollChanged || remoteImagesChanged)

  async function handleSave(): Promise<void> {
    if (!canSave || !settings) return
    setSaveState('loading')
    setSaveError(null)
    try {
      let next = settings
      if (syncFromChanged) next = await window.api.settings.setSyncFromMs(parsedSyncFromMs)
      if (pollChanged)
        next = await window.api.settings.setPollIntervalMinutes(Math.round(parsedPoll))
      if (remoteImagesChanged)
        next = await window.api.settings.setLoadRemoteImages(loadRemoteImages)
      setSettings(next)
      setSyncFromDate(msToDateInput(next.syncFromMs))
      setPollMinutes(String(next.pollIntervalMinutes))
      setLoadRemoteImages(next.loadRemoteImages)
      setSaveState('idle')
      setSavedFlash(true)
      setTimeout(() => setSavedFlash(false), 1500)
    } catch (err) {
      setSaveError(errorMessage(err))
      setSaveState('error')
    }
  }

  const syncFromLabel = settings ? new Date(settings.syncFromMs).toLocaleDateString() : '…'
  const presetLabel = (minutes: number): string =>
    minutes === 60 ? t('sync.presetOneHour') : t('sync.presetMinutes', { count: minutes })

  const lastSyncedLabel = deviceSync?.lastSyncedAt
    ? new Date(deviceSync.lastSyncedAt).toLocaleString()
    : t('deviceSync.neverSynced')
  const deviceSyncPending = syncNowState === 'loading' || deviceSync?.syncing === true

  async function handleSyncNow(): Promise<void> {
    if (deviceSyncPending) return
    setSyncNowState('loading')
    try {
      const next = await window.api.deviceSync.syncNow()
      setDeviceSync(next)
      setSyncNowState('success')
      setTimeout(() => setSyncNowState('idle'), 2000)
    } catch (err) {
      setDeviceSync((current) => (current ? { ...current, lastError: errorMessage(err) } : current))
      setSyncNowState('error')
    }
  }

  async function handleListenOnly(enabled: boolean): Promise<void> {
    setDeviceBusy(true)
    try {
      setDeviceSync(await window.api.deviceSync.setListenOnly(enabled))
    } catch (err) {
      setDeviceSync((current) => current && { ...current, lastError: errorMessage(err) })
    } finally {
      setDeviceBusy(false)
    }
  }

  async function handleDisconnect(): Promise<void> {
    setDeviceBusy(true)
    try {
      setDeviceSync(await window.api.deviceSync.disconnect())
      setShowSetup(false)
    } catch (err) {
      setDeviceSync((current) => current && { ...current, lastError: errorMessage(err) })
    } finally {
      setDeviceBusy(false)
    }
  }

  async function handleRename(name: string): Promise<void> {
    const trimmed = name.trim()
    if (!trimmed || !deviceSync || trimmed === deviceSync.deviceName) return
    setDeviceBusy(true)
    try {
      setDeviceSync(await window.api.deviceSync.setDeviceName(trimmed))
    } catch (err) {
      setDeviceSync((current) => current && { ...current, lastError: errorMessage(err) })
    } finally {
      setDeviceBusy(false)
    }
  }

  return (
    <section className="space-y-10">
      <div>
        <h2 className="text-base font-semibold">{t('sync.title')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('sync.pageDescription')}</p>
      </div>

      {/* Mail sync */}
      <div className="space-y-6">
        <div>
          <h3 className="text-sm font-semibold">{t('sync.mailTitle')}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('sync.description', {
              date: syncFromLabel,
              archiveDays: ARCHIVE_RETENTION_DAYS,
              completedDays: COMPLETED_RETENTION_DAYS
            })}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="syncFrom">{t('sync.syncFrom')}</Label>
          <div className="flex items-center gap-2">
            <Input
              id="syncFrom"
              name="syncFromDate"
              type="date"
              max={msToDateInput(todayMidnight)}
              value={syncFromDate}
              onChange={(e) => setSyncFromDate(e.target.value)}
              className="w-44"
            />
            <span className="text-sm text-muted-foreground">{t('sync.syncFromHint')}</span>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="poll">{t('sync.pollInterval')}</Label>
          <div className="flex items-center gap-2">
            <Input
              id="poll"
              name="pollIntervalMinutes"
              type="number"
              min={POLL_MIN_MINUTES}
              max={POLL_MAX_MINUTES}
              value={pollMinutes}
              onChange={(e) => setPollMinutes(e.target.value)}
              className="w-32"
            />
            <span className="text-sm text-muted-foreground">
              {t('sync.pollIntervalHint', { min: POLL_MIN_MINUTES, max: POLL_MAX_MINUTES })}
            </span>
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            {POLL_PRESETS.map((p) => (
              <Button
                key={p.minutes}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPollMinutes(String(p.minutes))}
              >
                {presetLabel(p.minutes)}
              </Button>
            ))}
          </div>
        </div>

        <Label htmlFor="loadRemoteImages" className="flex cursor-pointer items-start gap-3">
          <input
            id="loadRemoteImages"
            type="checkbox"
            checked={loadRemoteImages}
            onChange={(e) => setLoadRemoteImages(e.target.checked)}
            className="mt-0.5 size-4 rounded border-input"
          />
          <span className="space-y-0.5">
            <span className="block text-sm font-medium">{t('sync.loadRemoteImages')}</span>
            <span className="block text-xs font-normal text-muted-foreground">
              {t('sync.loadRemoteImagesHint')}
            </span>
          </span>
        </Label>

        <div className="flex items-center gap-3 pt-2">
          <Button onClick={handleSave} disabled={!canSave || saveState === 'loading'}>
            {saveState === 'loading' && <Loader2Icon className="animate-spin" />}
            {t('common.save')}
          </Button>
          {savedFlash && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <CheckIcon className="size-3.5" />
              {t('common.saved')}
            </span>
          )}
          {saveError && <span className="text-xs text-destructive">{saveError}</span>}
        </div>
      </div>

      {/* Cross-device sync */}
      <div className="space-y-5 border-t pt-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <MonitorSmartphoneIcon className="size-4 text-muted-foreground" />
              {t('deviceSync.title')}
            </h3>
            <p className="mt-1 max-w-prose text-xs text-muted-foreground">
              {t('deviceSync.description')}
            </p>
          </div>
          {deviceSync?.enabled && (
            <span className="flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600">
              <span className="size-1.5 rounded-full bg-emerald-500" />
              {t('deviceSync.connected')}
            </span>
          )}
        </div>

        {!deviceSync?.enabled && !showSetup && (
          <>
            <div className="rounded-lg border bg-muted/20 p-4 text-xs leading-relaxed text-muted-foreground">
              <p className="mb-2 flex items-center gap-1.5 font-medium text-foreground">
                <LockIcon className="size-3.5" />
                {t('deviceSync.scopeTitle')}
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li>{t('deviceSync.scopeSynced')}</li>
                <li>{t('deviceSync.scopeLocal')}</li>
                <li>{t('deviceSync.scopeEncrypted')}</li>
              </ul>
            </div>
            <Button onClick={() => setShowSetup(true)}>{t('deviceSync.setupAction')}</Button>
          </>
        )}

        {showSetup && (
          <SetupWizard
            existing={deviceSync?.enabled ? deviceSync : null}
            onCancel={() => setShowSetup(false)}
            onDone={(config) => {
              setDeviceSync(config)
              setDeviceNameDraft(config.deviceName)
              setShowSetup(false)
            }}
          />
        )}

        {deviceSync?.enabled && (
          <div className="space-y-4">
            <div className="space-y-1 rounded-md border bg-muted/30 p-3 text-sm">
              <div className="flex items-center gap-2 font-medium">
                {deviceSync.transport === 'folder' ? (
                  <FolderIcon className="size-4" />
                ) : deviceSync.transport === 'libsql' ? (
                  <ShieldCheckIcon className="size-4" />
                ) : (
                  <CloudIcon className="size-4" />
                )}
                {t(transportLabel(deviceSync.transport))}
                <span className="text-xs font-normal text-muted-foreground">
                  · {t('deviceSync.lastSynced', { when: lastSyncedLabel })} ·{' '}
                  {t('deviceSync.deviceCount', { count: deviceSync.deviceCount })}
                </span>
              </div>
              {deviceSync.webdav && (
                <div className="text-xs text-muted-foreground">
                  <code className="font-mono">{deviceSync.webdav.url}</code> ·{' '}
                  {deviceSync.webdav.username}
                </div>
              )}
              {deviceSync.folder && (
                <div className="break-all text-xs text-muted-foreground">
                  <code className="font-mono">{deviceSync.folder.path}</code>
                </div>
              )}
              {deviceSync.libsql && (
                <div className="text-xs text-muted-foreground">
                  <code className="font-mono">{deviceSync.libsql.databaseUrl}</code>
                </div>
              )}
              {deviceSync.lastError && (
                <p className="text-xs text-destructive">
                  {t('deviceSync.lastError', { message: errorMessage(deviceSync.lastError) })}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={handleSyncNow}
                disabled={deviceSyncPending}
              >
                {deviceSyncPending ? (
                  <Loader2Icon className="motion-safe:animate-spin" />
                ) : syncNowState === 'success' ? (
                  <CheckIcon />
                ) : (
                  <RefreshCwIcon />
                )}
                {t(deviceSyncPending ? 'deviceSync.syncing' : 'deviceSync.syncNow')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowSetup((v) => !v)}
                disabled={deviceBusy}
              >
                {showSetup ? t('common.cancel') : t('deviceSync.manage')}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleDisconnect} disabled={deviceBusy}>
                {t('deviceSync.disconnect')}
              </Button>
            </div>

            <p className="text-xs text-muted-foreground">
              {t('deviceSync.mergedSummary', {
                pulled: deviceSync.lastPullCount,
                pushed: deviceSync.lastPushCount
              })}
            </p>

            <Label
              htmlFor="listenOnly"
              className="flex cursor-pointer items-start gap-3 border-t pt-4"
            >
              <input
                id="listenOnly"
                type="checkbox"
                checked={deviceSync.listenOnly}
                onChange={(e) => handleListenOnly(e.target.checked)}
                disabled={deviceBusy}
                className="mt-0.5 size-4 rounded border-input"
              />
              <span className="space-y-0.5">
                <span className="block text-sm font-medium">{t('deviceSync.listenOnly')}</span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {t('deviceSync.listenOnlyHint')}
                </span>
              </span>
            </Label>

            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <ChevronDownIcon
                className={cn('size-3.5 transition-transform', showAdvanced && 'rotate-180')}
              />
              {t('deviceSync.deviceName')}
            </button>
            {showAdvanced && (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Input
                    value={deviceNameDraft}
                    onChange={(e) => setDeviceNameDraft(e.target.value)}
                    className="w-64"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleRename(deviceNameDraft)}
                    disabled={deviceBusy || deviceNameDraft.trim() === deviceSync.deviceName}
                  >
                    {t('common.save')}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t('deviceSync.deviceNameHint')}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
