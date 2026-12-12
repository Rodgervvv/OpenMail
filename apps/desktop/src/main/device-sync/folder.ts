import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DEVICE_SYNC_DIRECTORY } from '../../shared/settings'
import { type DeviceSyncTransport, MAX_SNAPSHOT_BYTES, type RemoteDeviceFile } from './types'

/**
 * Snapshots inside a folder the user picked — typically a folder their cloud
 * drive app already syncs (OneDrive, Aliyun Drive, iCloud Drive) or a network
 * share. No API, no account, works everywhere.
 */
export function createFolderTransport(rootPath: string): DeviceSyncTransport {
  const directory = join(rootPath, DEVICE_SYNC_DIRECTORY)
  const devicesDir = join(directory, 'devices')

  async function ensureDirectories(): Promise<void> {
    await mkdir(devicesDir, { recursive: true })
  }

  function snapshotPath(deviceId: string): string {
    if (!/^[A-Za-z0-9._-]+$/.test(deviceId)) throw new Error('Invalid device id.')
    return join(devicesDir, `${deviceId}.omsync`)
  }

  const transport: DeviceSyncTransport = {
    kind: 'folder',
    async test() {
      await ensureDirectories()
      const probe = join(devicesDir, '.probe.tmp')
      await writeFile(probe, 'ok', 'utf8')
      await rm(probe, { force: true })
      await readdir(devicesDir)
    },
    async list() {
      await ensureDirectories()
      let names: string[]
      try {
        names = await readdir(devicesDir)
      } catch {
        return []
      }
      const files: RemoteDeviceFile[] = []
      for (const name of names) {
        if (!name.endsWith('.omsync')) continue
        const path = join(devicesDir, name)
        try {
          const info = await stat(path)
          files.push({
            deviceId: name.slice(0, -'.omsync'.length),
            etag: `${info.size}-${Math.round(info.mtimeMs)}`,
            modifiedAt: Math.round(info.mtimeMs)
          })
        } catch {
          // File vanished mid-scan — ignore.
        }
      }
      return files
    },
    async download(deviceId) {
      const path = snapshotPath(deviceId)
      const info = await stat(path)
      if (info.size > MAX_SNAPSHOT_BYTES) throw new Error('Sync snapshot is unexpectedly large.')
      return readFile(path)
    },
    async upload(deviceId, data) {
      await ensureDirectories()
      await writeFile(snapshotPath(deviceId), data)
    }
  }

  return transport
}
