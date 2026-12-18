import { decryptSnapshot, encryptSnapshot } from '../src/main/device-sync/crypto'
import { isEncryptedSnapshot, runSyncRound } from '../src/main/device-sync/engine'
import { createFolderTransport } from '../src/main/device-sync/folder'
import { createGitTransport } from '../src/main/device-sync/git'
import { mergeSnapshots, parseSnapshot } from '../src/main/device-sync/snapshot'

// Type-only names are runtime exports for the .mjs test runner after esbuild
// bundles this bridge. Keep this file free of test state and assertions.
export {
  createFolderTransport,
  createGitTransport,
  decryptSnapshot,
  encryptSnapshot,
  isEncryptedSnapshot,
  mergeSnapshots,
  parseSnapshot,
  runSyncRound
}
