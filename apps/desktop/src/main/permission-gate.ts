import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { BrowserWindow, shell } from 'electron'
import { i18nError } from '../shared/i18n'
import type {
  PermissionCopyKey,
  PermissionKind,
  PermissionPrompt,
  PermissionPromptDecision,
  PermissionPromptMode,
  PermissionSettingsTarget,
  PermissionSnapshot,
  PermissionStatus
} from '../shared/permissions'
import { hostNeedsLocalNetworkPermission } from './local-network'

const permissionContext = new AsyncLocalStorage<PermissionPromptMode>()
const KINDS: readonly PermissionKind[] = ['keychain', 'contacts', 'folder', 'logs', 'localNetwork']

const states = new Map<PermissionKind, PermissionStatus>()
const pendingById = new Map<
  string,
  { prompt: PermissionPrompt; resolve: (allowed: boolean) => void }
>()
const pendingByKind = new Map<PermissionKind, string>()
let runtimeOverride: { platform?: NodeJS.Platform; macosVersion?: string } | null = null
let revision = 0
let consentPath: string | null = null
const durableKinds = ['keychain', 'localNetwork'] as const
const durableConsent: Partial<Record<PermissionKind, 'allowed' | 'denied'>> = {}

/** Remember the user's authorization to attempt system access on this device. */
export function initPermissionConsent(path: string): void {
  consentPath = path
  try {
    const stored = JSON.parse(readFileSync(path, 'utf8'))
    for (const kind of durableKinds) {
      if (stored[kind] === 'allowed' || stored[kind] === 'denied') {
        states.set(kind, stored[kind])
        durableConsent[kind] = stored[kind]
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[permissions] unable to restore consent:', error)
    }
  }
}

function persistConsent(): void {
  if (!consentPath) return
  try {
    const temporary = `${consentPath}.tmp`
    writeFileSync(temporary, JSON.stringify(durableConsent), { mode: 0o600 })
    renameSync(temporary, consentPath)
  } catch (error) {
    console.warn('[permissions] unable to save consent:', error)
  }
}

export function setPermissionRuntimeForTests(
  runtime: { platform?: NodeJS.Platform; macosVersion?: string } | null
): void {
  runtimeOverride = runtime
}

function supports(kind: PermissionKind): boolean {
  const platform = runtimeOverride?.platform ?? process.platform
  if (kind === 'keychain' || kind === 'contacts') return platform === 'darwin'
  if (kind === 'localNetwork') {
    if (platform !== 'darwin') return false
    const explicit = runtimeOverride?.macosVersion ?? process.getSystemVersion?.()
    const raw = explicit || release()
    const major = Number.parseInt(raw.split('.')[0] ?? '', 10)
    if (!Number.isFinite(major)) return false
    return explicit ? major >= 15 : major >= 24
  }
  return true
}

function currentState(kind: PermissionKind): PermissionStatus {
  if (!supports(kind)) return 'unavailable'
  return states.get(kind) ?? 'needs'
}

function setState(kind: PermissionKind, state: PermissionStatus): void {
  if (!supports(kind)) return
  states.set(kind, state)
  if ((kind === 'keychain' || kind === 'localNetwork') && state !== 'prompting') {
    durableConsent[kind] = state === 'allowed' ? 'allowed' : 'denied'
    persistConsent()
  }
}

export function getPermissionSnapshot(): PermissionSnapshot {
  return {
    revision,
    pending: [...pendingById.values()].map(({ prompt }) => ({ ...prompt })),
    statuses: Object.fromEntries(KINDS.map((kind) => [kind, currentState(kind)])) as Record<
      PermissionKind,
      PermissionStatus
    >
  }
}

function broadcastPermissionState(): void {
  revision += 1
  const snapshot = getPermissionSnapshot()
  const windows =
    typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : []
  for (const win of windows) {
    if (!win.isDestroyed()) win.webContents.send('permissions:changed', snapshot)
  }
}

export function currentPermissionMode(): PermissionPromptMode {
  return permissionContext.getStore() ?? 'interactive'
}

export function runAsBackground<T>(task: () => T): T {
  return permissionContext.run('background', task)
}

export function runAsInteractive<T>(task: () => T): T {
  return permissionContext.run('interactive', task)
}

export function runWithPermissionMode<T>(mode: PermissionPromptMode, task: () => T): T {
  return permissionContext.run(mode, task)
}

export function setPermissionStatus(kind: PermissionKind, status: PermissionStatus): void {
  setState(kind, status)
  broadcastPermissionState()
}

export function permissionDeniedError(): Error {
  return Object.assign(i18nError('errors.permission.cancelled'), {
    code: 'PERMISSION_DENIED'
  })
}

export function isPermissionDeniedError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'PERMISSION_DENIED'
}

export function askPermission(
  kind: PermissionKind,
  copy: PermissionCopyKey,
  options: { mode?: PermissionPromptMode; oneTime?: boolean } = {}
): Promise<boolean> {
  if (!supports(kind)) return Promise.resolve(true)
  const mode = options.mode ?? currentPermissionMode()
  const state = currentState(kind)
  if (!options.oneTime && state === 'allowed') return Promise.resolve(true)
  if (mode === 'background' && state === 'denied') return Promise.resolve(false)

  const existingId = pendingByKind.get(kind)
  if (existingId) {
    const existing = pendingById.get(existingId)
    if (existing) {
      if (mode === 'interactive' && existing.prompt.mode === 'background') {
        existing.prompt = { ...existing.prompt, copy, mode }
        broadcastPermissionState()
      }
      return new Promise((resolve) => {
        const prior = existing.resolve
        existing.resolve = (allowed) => {
          prior(allowed)
          resolve(allowed)
        }
      })
    }
  }

  const id = randomUUID()
  let resolve!: (allowed: boolean) => void
  const promise = new Promise<boolean>((resolvePromise) => {
    resolve = resolvePromise
  })
  pendingById.set(id, { prompt: { id, kind, copy, mode }, resolve })
  pendingByKind.set(kind, id)
  setState(kind, 'prompting')
  broadcastPermissionState()
  return promise
}

export function promoteMailPermissionPrompt(): void {
  let changed = false
  for (const entry of pendingById.values()) {
    const { copy, mode } = entry.prompt
    if (
      mode === 'background' &&
      (copy === 'mail' || copy === 'mailNetwork' || copy === 'mailUpdate')
    ) {
      entry.prompt = { ...entry.prompt, mode: 'interactive' }
      changed = true
    }
  }
  if (changed) broadcastPermissionState()
}

export function respondToPermission(id: string, decision: PermissionPromptDecision): void {
  const entry = pendingById.get(id)
  if (!entry) return
  pendingById.delete(id)
  if (pendingByKind.get(entry.prompt.kind) === id) pendingByKind.delete(entry.prompt.kind)
  const allowed = decision === 'allow'
  setState(
    entry.prompt.kind,
    allowed ? 'allowed' : entry.prompt.mode === 'background' ? 'denied' : 'needs'
  )
  broadcastPermissionState()
  entry.resolve(allowed)
}

export async function withPermission<T>(
  kind: PermissionKind,
  copy: PermissionCopyKey,
  task: () => Promise<T> | T,
  options: { mode?: PermissionPromptMode; oneTime?: boolean } = {}
): Promise<T> {
  const allowed = await askPermission(kind, copy, options)
  if (!allowed) throw permissionDeniedError()
  try {
    return await task()
  } finally {
    if (options.oneTime && currentState(kind) === 'allowed') {
      setState(kind, 'needs')
      broadcastPermissionState()
    }
  }
}

export function withKeychainPermission<T>(
  copy: PermissionCopyKey,
  task: () => Promise<T> | T
): Promise<T> {
  return withPermission('keychain', copy, task).catch((error) => {
    if (!isPermissionDeniedError(error)) {
      setState('keychain', 'denied')
      broadcastPermissionState()
    }
    throw error
  })
}

export function withOneTimePermission<T>(
  kind: 'folder' | 'logs',
  copy: PermissionCopyKey,
  task: () => Promise<T> | T
): Promise<T> {
  return withPermission(kind, copy, task, { oneTime: true })
}

export async function withLocalNetworkPermission<T>(
  copy: PermissionCopyKey,
  host: string,
  task: () => Promise<T> | T
): Promise<T> {
  if (!supports('localNetwork')) return task()
  if (!(await hostNeedsLocalNetworkPermission(host))) return task()
  try {
    return await withPermission('localNetwork', copy, task)
  } catch (error) {
    const code = (error as { code?: string } | null)?.code
    if ((code === 'EACCES' || code === 'EPERM') && currentState('localNetwork') === 'allowed') {
      setState('localNetwork', 'denied')
      broadcastPermissionState()
    }
    throw error
  }
}

export async function withLocalNetworkUrlPermission<T>(
  copy: PermissionCopyKey,
  url: string,
  task: () => Promise<T> | T
): Promise<T> {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return task()
  }
  return withLocalNetworkPermission(copy, host, task)
}

export async function openPermissionSettings(target: PermissionSettingsTarget): Promise<void> {
  if ((runtimeOverride?.platform ?? process.platform) !== 'darwin') return
  const urls: Record<PermissionSettingsTarget, string> = {
    contacts: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts',
    localNetwork: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork'
  }
  await shell.openExternal(urls[target])
}

export function resetPermissionGateForTests(): void {
  states.clear()
  pendingById.clear()
  pendingByKind.clear()
  runtimeOverride = null
  consentPath = null
  for (const kind of durableKinds) delete durableConsent[kind]
  revision = 0
}
