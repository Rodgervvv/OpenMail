import type { MessageKey } from '@shared/i18n'
import {
  ARCHIVE_RETENTION_MS,
  COMPLETED_CACHE_RETENTION_MS,
  DEVICE_SYNC_DIRECTORY,
  type DeviceSyncConfig,
  type DeviceSyncSetup,
  type DeviceSyncTransport,
  type FolderSetup,
  type GitSetup,
  type LibsqlSetup,
  POLL_DEFAULT_MINUTES,
  POLL_MAX_MINUTES,
  POLL_MIN_MINUTES,
  type UiSettings,
  type WebDavSetup
} from '@shared/settings'
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloudIcon,
  FolderIcon,
  GitBranchIcon,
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

type MethodKind = 'git' | 'webdav' | 'folder' | 'libsql'

type MethodOption = {
  kind: MethodKind
  titleKey: MessageKey
  hintKey: MessageKey
  icon: React.ComponentType<{ className?: string }>
}

const METHOD_GROUPS: { labelKey: MessageKey; methods: MethodOption[] }[] = [
  {
    labelKey: 'deviceSync.groupProtocols',
    methods: [
      {
        kind: 'git',
        titleKey: 'deviceSync.methodGit',
        hintKey: 'deviceSync.methodGitHint',
        icon: GitBranchIcon
      },
      {
        kind: 'webdav',
        titleKey: 'deviceSync.methodWebdav',
        hintKey: 'deviceSync.methodWebdavHint',
        icon: GlobeIcon
      }
    ]
  },
  {
    labelKey: 'deviceSync.groupFiles',
    methods: [
      {
        kind: 'folder',
        titleKey: 'deviceSync.methodFolder',
        hintKey: 'deviceSync.methodFolderHint',
        icon: FolderIcon
      }
    ]
  },
  {
    labelKey: 'deviceSync.groupLegacy',
    methods: [
      {
        kind: 'libsql',
        titleKey: 'deviceSync.methodLibsql',
        hintKey: 'deviceSync.methodLibsqlHint',
        icon: ShieldCheckIcon
      }
    ]
  }
]

const METHOD_BY_KIND = new Map(
  METHOD_GROUPS.flatMap((group) => group.methods).map((method) => [method.kind, method])
)

// ---------------------------------------------------------------------------
// Cross-device sync section
// ---------------------------------------------------------------------------

function transportLabel(t: DeviceSyncTransport | null): MessageKey {
  if (t === 'folder') return 'deviceSync.transportFolder'
  if (t === 'libsql') return 'deviceSync.transportLibsql'
  if (t === 'git') return 'deviceSync.transportGit'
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
  const initialKind: MethodKind | null = existing?.transport ?? null
  const [kind, setKind] = useState<MethodKind | null>(initialKind)
  const [url, setUrl] = useState(existing?.webdav?.url ?? '')
  const [username, setUsername] = useState(existing?.webdav?.username ?? '')
  const [password, setPassword] = useState('')
  const [directory, setDirectory] = useState(existing?.webdav?.directory ?? DEVICE_SYNC_DIRECTORY)
  const [allowSelfSigned, setAllowSelfSigned] = useState(existing?.webdav?.allowSelfSigned ?? false)
  const [folderPath, setFolderPath] = useState(existing?.folder?.path ?? '')
  const [gitRepoPath, setGitRepoPath] = useState(existing?.git?.repoPath ?? '')
  const [gitRemote, setGitRemote] = useState(existing?.git?.remote ?? 'origin')
  const [gitBranch, setGitBranch] = useState(existing?.git?.branch ?? '')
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
    if (kind === 'git') {
      const setup: GitSetup = {
        repoPath: gitRepoPath.trim(),
        remote: gitRemote.trim() || 'origin',
        branch: gitBranch.trim()
      }
      return { transport: 'git', git: setup, passphrase: passphrase.trim() }
    }
    if (kind === 'libsql') {
      const setup: LibsqlSetup = { databaseUrl: databaseUrl.trim() }
      if (authToken.trim()) setup.authToken = authToken.trim()
      return { transport: 'libsql', libsql: setup, passphrase: passphrase.trim() }
    }
    const setup: WebDavSetup = {
      preset: 'custom',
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
    if (kind === 'git') {
      return gitRepoPath.trim().length > 0 && gitRemote.trim().length > 0 && hasPassphrase
    }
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

  async function handlePickGitRepo(): Promise<void> {
    const picked = await window.api.deviceSync.pickFolder()
    if (picked) setGitRepoPath(picked)
  }

  function chooseMethod(next: MethodKind): void {
    setKind(next)
    setTestState('idle')
    setTestMessage(null)
    setConnectState('idle')
    setConnectError(null)
  }

  const selected = kind ? METHOD_BY_KIND.get(kind) : undefined

  return (
    <div className="space-y-6 rounded-xl border border-border p-4">
      {!kind && (
        <div className="space-y-5">
          <div>
            <h3 className="text-sm font-semibold">{t('deviceSync.chooseMethodTitle')}</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t('deviceSync.chooseMethodDescription')}
            </p>
          </div>
          {METHOD_GROUPS.map((group) => (
            <div key={group.labelKey}>
              <p className="mb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                {t(group.labelKey)}
              </p>
              <div className="overflow-hidden rounded-lg border">
                {group.methods.map((method, index) => (
                  <button
                    key={method.kind}
                    type="button"
                    onClick={() => chooseMethod(method.kind)}
                    className={cn(
                      'flex w-full items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none',
                      index > 0 && 'border-t'
                    )}
                  >
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                      <method.icon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{t(method.titleKey)}</span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                        {t(method.hintKey)}
                      </span>
                    </span>
                    <ChevronRightIcon className="mt-1 size-4 shrink-0 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {selected && (
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
              <selected.icon className="size-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">{t(selected.titleKey)}</h3>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t(selected.hintKey)}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => {
              setKind(null)
              setTestState('idle')
              setTestMessage(null)
              setConnectState('idle')
              setConnectError(null)
            }}
          >
            {t('deviceSync.changeMethod')}
          </Button>
        </div>
      )}

      {kind === 'git' && (
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="gitRepoPath">{t('deviceSync.gitRepoPath')}</Label>
            <div className="flex items-center gap-2">
              <Input
                id="gitRepoPath"
                value={gitRepoPath}
                onChange={(e) => setGitRepoPath(e.target.value)}
                placeholder="/Users/you/code/openmail-sync"
              />
              <Button type="button" variant="outline" onClick={handlePickGitRepo}>
                {t('deviceSync.chooseFolder')}
              </Button>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('deviceSync.gitRepoHint')}
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="gitRemote">{t('deviceSync.gitRemote')}</Label>
              <Input
                id="gitRemote"
                value={gitRemote}
                onChange={(e) => setGitRemote(e.target.value)}
                placeholder="origin"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('deviceSync.gitRemoteHint')}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="gitBranch">{t('deviceSync.gitBranch')}</Label>
              <Input
                id="gitBranch"
                value={gitBranch}
                onChange={(e) => setGitBranch(e.target.value)}
                placeholder="main"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('deviceSync.gitBranchHint')}
              </p>
            </div>
          </div>
        </div>
      )}

      {kind === 'webdav' && (
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="webdavUrl">{t('deviceSync.serverUrl')}</Label>
            <Input
              id="webdavUrl"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://dav.example.com/dav/"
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

      {kind && (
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
      )}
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
                ) : deviceSync.transport === 'git' ? (
                  <GitBranchIcon className="size-4" />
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
              {deviceSync.git && (
                <div className="break-all text-xs text-muted-foreground">
                  <code className="font-mono">{deviceSync.git.repoPath}</code> ·{' '}
                  {deviceSync.git.remote}/
                  {deviceSync.git.branch || t('deviceSync.gitBranchCurrent')}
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
