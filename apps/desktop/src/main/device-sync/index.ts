import { app, BrowserWindow, dialog } from 'electron'
import type { DeviceSyncConfig, DeviceSyncSetup } from '../../shared/settings'
import {
  isPermissionDeniedError,
  runAsBackground,
  setPermissionStatus,
  withLocalNetworkUrlPermission,
  withOneTimePermission,
  withPermission
} from '../permission-gate'
import {
  configureDeviceSync,
  type DeviceSyncSecrets,
  disconnectDeviceSync,
  getDeviceSyncConfig,
  getDeviceSyncInternalState,
  getDeviceSyncSecrets,
  patchDeviceSyncStatus,
  resolveDeviceSyncSetup,
  setDeviceSyncDeviceName,
  setDeviceSyncListenOnly
} from '../settings-store'
import { decryptSnapshot, encryptSnapshot } from './crypto'
import { runSyncRound } from './engine'
import { createFolderTransport } from './folder'
import { createGitTransport } from './git'
import { createLibsqlTransport } from './libsql'
import type { DeviceSyncTransport } from './types'
import { createWebDavTransport } from './webdav'

/** Where a setup or stored config sends its snapshots. */
export function transportForSecrets(secrets: DeviceSyncSecrets): DeviceSyncTransport {
  if (secrets.transport === 'webdav') {
    if (!secrets.webdav) throw new Error('WebDAV configuration is incomplete.')
    return createWebDavTransport(secrets.webdav)
  }
  if (secrets.transport === 'folder') {
    if (!secrets.folderPath) throw new Error('Folder configuration is incomplete.')
    return createFolderTransport(secrets.folderPath)
  }
  if (secrets.transport === 'git') {
    if (!secrets.git) throw new Error('Git configuration is incomplete.')
    return createGitTransport(secrets.git)
  }
  if (!secrets.libsql) throw new Error('Turso configuration is incomplete.')
  return createLibsqlTransport(secrets.libsql, secrets.passphrase)
}

/** Settings "Test connection": resolve + validate without persisting. */
export async function testDeviceSyncSetup(setup: DeviceSyncSetup): Promise<void> {
  const secrets = await resolveDeviceSyncSetup(setup, 'deviceSyncTest')
  await withTransportAccess(secrets, () => transportForSecrets(secrets).test(), 'deviceSyncTest')
}

function withTransportAccess<T>(
  secrets: DeviceSyncSecrets,
  task: () => Promise<T> | T,
  copy: 'deviceSyncTest' | 'deviceSyncSync'
): Promise<T> {
  if (secrets.transport === 'folder') {
    return withPermission(
      'folder',
      copy === 'deviceSyncTest' ? 'deviceSyncFolderTest' : 'deviceSyncFolderSync',
      task
    )
  }
  if (secrets.transport === 'git') {
    return withPermission(
      'folder',
      copy === 'deviceSyncTest' ? 'deviceSyncFolderTest' : 'deviceSyncFolderSync',
      task
    )
  }
  const endpoint = secrets.webdav?.url ?? secrets.libsql?.databaseUrl ?? ''
  return withLocalNetworkUrlPermission('deviceSyncNetwork', endpoint, task)
}

let activeRound: Promise<void> | null = null
let queued = false

/**
 * Pull remote snapshots, merge, apply, then push this device's snapshot.
 * Serialized so a 60-second tick can't overlap a manual "Sync now"; a call
 * that lands mid-round schedules exactly one follow-up round.
 *
 * The failure is recorded in the status and re-thrown so callers that the
 * user is waiting on (Connect & sync) can surface it. Fire-and-forget
 * callers catch it themselves.
 */
export function syncDeviceNow(): Promise<void> {
  if (activeRound) {
    queued = true
    return activeRound
  }
  activeRound = (async () => {
    do {
      queued = false
      try {
        await runOnce()
      } catch (err) {
        console.error('[device-sync] round failed:', err)
        await patchDeviceSyncStatus({
          lastError: err instanceof Error ? err.message : String(err)
        }).catch(() => {})
        throw err
      }
    } while (queued)
  })().finally(() => {
    activeRound = null
    broadcastStatus()
  })
  broadcastStatus()
  return activeRound
}

async function runOnce(): Promise<void> {
  const secrets = await getDeviceSyncSecrets()
  if (!secrets) return
  const config = await getDeviceSyncConfig()
  const internal = await getDeviceSyncInternalState()
  const result = await withTransportAccess(
    secrets,
    () =>
      runSyncRound({
        transport: transportForSecrets(secrets),
        device: {
          id: config.deviceId,
          name: config.deviceName,
          appVersion: app.getVersion()
        },
        passphrase: secrets.passphrase,
        lastPushedHash: internal.lastPushedHash,
        remoteEtags: internal.remoteEtags,
        decrypt: decryptSnapshot,
        encrypt: encryptSnapshot
      }),
    'deviceSyncSync'
  )
  await patchDeviceSyncStatus({
    lastSyncedAt: Date.now(),
    lastError: null,
    deviceCount: result.deviceCount,
    lastPullCount: result.pulledRecords,
    lastPushCount: result.pushedRecords,
    lastPushedHash: result.pushedHash ?? internal.lastPushedHash,
    remoteEtags: result.remoteEtags
  })
}

/** Push the fresh status to the Settings page while it's open. */
function broadcastStatus(): void {
  getDeviceSyncStatus()
    .then((config) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('deviceSync:changed', config)
      }
    })
    .catch(() => {})
}

/**
 * Schedule a sync shortly after a local edit. Every local change (category
 * rename, manual re-tag, AI verdict) lands here — debounced so a burst of
 * edits produces one upload instead of one per change.
 */
let debounceTimer: NodeJS.Timeout | null = null
export function requestDeviceSyncSoon(): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    runAsBackground(() => syncDeviceNow()).catch((err) =>
      console.error('[device-sync] push failed:', err)
    )
  }, 3_000)
}

/**
 * Settings "Connect & sync": persist, then run a first round. A failure
 * here is surfaced to the caller so the wizard stays open — the setup itself
 * is saved, so the user can fix the password/passphrase and retry.
 */
export async function connectDeviceSync(setup: DeviceSyncSetup): Promise<void> {
  await configureDeviceSync(setup)
  try {
    await syncDeviceNow()
  } catch (err) {
    console.error('[device-sync] first round failed:', err)
    throw err
  }
}

/** Folder picker for the local-folder transport (main window dialog). */
export async function showSyncFolderDialog(): Promise<string | null> {
  const window = BrowserWindow.getAllWindows()[0]
  try {
    const result = await withOneTimePermission('folder', 'deviceSyncFolder', () =>
      dialog.showOpenDialog(window, {
        properties: ['openDirectory', 'createDirectory']
      })
    )
    if (result.canceled || result.filePaths.length === 0) return null
    setPermissionStatus('folder', 'allowed')
    return result.filePaths[0]
  } catch (error) {
    if (isPermissionDeniedError(error)) return null
    throw error
  }
}

/** Renderer-facing status after a mutation. */
export async function getDeviceSyncStatus(): Promise<DeviceSyncConfig> {
  const config = await getDeviceSyncConfig()
  return { ...config, syncing: config.enabled && activeRound !== null }
}

export async function disconnectDeviceSyncAndClear(): Promise<DeviceSyncConfig> {
  await disconnectDeviceSync()
  return getDeviceSyncStatus()
}

/** Toggle "receive categories only"; returns the fresh status. */
export async function setListenOnly(enabled: boolean): Promise<DeviceSyncConfig> {
  await setDeviceSyncListenOnly(enabled)
  return getDeviceSyncStatus()
}

/** Rename this device; returns the fresh status. */
export async function renameDevice(name: string): Promise<DeviceSyncConfig> {
  await setDeviceSyncDeviceName(name)
  return getDeviceSyncStatus()
}
