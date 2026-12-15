import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const PASS = 'openmail-device-sync-process-check'

export const STORE_STUB = `
const state = () => globalThis.__openmailSyncTestState

exports.SYNC_KV_KEYS = {
  summaryLanguage: 'summaryLanguage',
  uncategorizedAction: 'uncategorizedAction',
  allowUncategorized: 'allowUncategorized',
  uncategorizedCountMode: 'uncategorizedCountMode'
}
exports.getUiSettings = async () => state().settings
exports.getSyncMeta = async () => state().meta
exports.listOverlayRecords = () => state().overlays
exports.applyOverlayIfNewer = (messageId, overlay, updatedAt) => {
  const current = state().overlays.find((record) => record.messageId === messageId)
  if (current && current.updatedAt >= updatedAt) return false
  state().overlays = state().overlays.filter((record) => record.messageId !== messageId)
  state().overlays.push({ messageId, ...overlay, updatedAt })
  return true
}
exports.applySyncedSettings = async (input) => {
  state().settings = { ...state().settings, ...input }
  state().meta = {
    categoryUpdatedAt: { ...input.categoryUpdatedAt },
    categoryDeletedAt: { ...input.categoryDeletedAt },
    kvUpdatedAt: { ...input.kvUpdatedAt }
  }
}
`

export const ELECTRON_STUB = `
exports.net = {
  fetch: (url, init) => fetch(url, init)
}
exports.session = {
  defaultSession: {
    setCertificateVerifyProc: () => {}
  }
}
`

export function createProfile(id, name, categoryName, updatedAt, includeLegacyCategory = false) {
  const localCategoryId = includeLegacyCategory ? 'local' : 'shared'
  return {
    device: { id, name, appVersion: 'test' },
    settings: {
      categories: [category(localCategoryId, categoryName, 0)],
      summaryLanguage: 'auto',
      uncategorizedAction: { kind: 'none' },
      allowUncategorized: true,
      uncategorizedCountMode: 'unread'
    },
    meta: {
      categoryUpdatedAt: { [localCategoryId]: updatedAt },
      categoryDeletedAt: {},
      kvUpdatedAt: {}
    },
    overlays: []
  }
}

export function category(id, name, position) {
  return {
    id,
    name,
    instructions: '',
    action: { kind: 'none' },
    icon: 'Tag',
    countMode: 'unread',
    position
  }
}

export function statePath(root, name) {
  return join(root, name)
}

export function readState(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function writeState(path, state) {
  writeFileSync(path, JSON.stringify(state, null, 2))
}
