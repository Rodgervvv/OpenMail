import { app, BrowserWindow, dialog } from 'electron'
import type { DeviceSyncConfig, DeviceSyncSetup } from '../../shared/settings'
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
  if (!secrets.libsql) throw new Error('Turso configuration is incomplete.')
  return createLibsqlTransport(secrets.libsql, secrets.passphrase)
}

/** Settings "Test connection": resolve + validate without persisting. */
export async function testDeviceSyncSetup(setup: DeviceSyncSetup): Promise<void> {
  const secrets = await resolveDeviceSyncSetup(setup)
  await transportForSecrets(secrets).test()
}

let syncing = false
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
export async function syncDeviceNow(): Promise<void> {
  if (syncing) {
    queued = true
    return
  }
  syncing = true
  try {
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
  } finally {
    syncing = false
  }
}

async function runOnce(): Promise<void> {
  const secrets = await getDeviceSyncSecrets()
  if (!secrets) return
  const config = await getDeviceSyncConfig()
  const internal = await getDeviceSyncInternalState()
  const result = await runSyncRound({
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
  })
  await patchDeviceSyncStatus({
    lastSyncedAt: Date.now(),
    lastError: null,
    deviceCount: result.deviceCount,
    lastPullCount: result.pulledRecords,
    lastPushCount: result.pushedRecords,
    lastPushedHash: result.pushedHash ?? internal.lastPushedHash,
    remoteEtags: result.remoteEtags
  })
  broadcastStatus()
}

/** Push the fresh status to the Settings page while it's open. */
function broadcastStatus(): void {
  getDeviceSyncConfig()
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
    syncDeviceNow().catch((err) => console.error('[device-sync] push failed:', err))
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
  const result = await dialog.showOpenDialog(window, {
    properties: ['openDirectory', 'createDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

/** Renderer-facing status after a mutation. */
export async function getDeviceSyncStatus(): Promise<DeviceSyncConfig> {
  return getDeviceSyncConfig()
}

export async function disconnectDeviceSyncAndClear(): Promise<DeviceSyncConfig> {
  await disconnectDeviceSync()
  return getDeviceSyncConfig()
}

/** Toggle "receive categories only"; returns the fresh status. */
export async function setListenOnly(enabled: boolean): Promise<DeviceSyncConfig> {
  await setDeviceSyncListenOnly(enabled)
  return getDeviceSyncConfig()
}

/** Rename this device; returns the fresh status. */
export async function renameDevice(name: string): Promise<DeviceSyncConfig> {
  await setDeviceSyncDeviceName(name)
  return getDeviceSyncConfig()
}
