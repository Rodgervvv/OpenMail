/** One device's encrypted snapshot as seen in the remote store. */
export type RemoteDeviceFile = {
  /** Stable per-install id; also the snapshot's file name. */
  deviceId: string
  /** Changes whenever the remote file is rewritten. */
  etag: string
  modifiedAt: number
}
/**
 * A dumb object store holding one snapshot per device. The sync engine never
 * writes another device's file, so implementations need no locking or
 * conflict handling — merging happens on the records inside the snapshots.
 */
export interface DeviceSyncTransport {
  readonly kind: 'webdav' | 'folder' | 'libsql' | 'git'
  /** Verify the connection and that the snapshot directory is writable. */
  test(): Promise<void>
  list(): Promise<RemoteDeviceFile[]>
  download(deviceId: string): Promise<Buffer>
  upload(deviceId: string, data: Buffer): Promise<void>
}

/** Upper bound for a single snapshot download (protects against bad files). */
export const MAX_SNAPSHOT_BYTES = 25 * 1024 * 1024
