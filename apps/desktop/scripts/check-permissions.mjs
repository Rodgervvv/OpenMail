#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const events = []
const shellCalls = []
globalThis.__openmailPermissionTest = { events, shellCalls }

const result = await build({
  entryPoints: [join(ROOT, 'scripts/check-permissions.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'openmail-permission-electron-stub',
      setup(builder) {
        builder.onResolve({ filter: /^electron$/ }, () => ({
          path: 'electron',
          namespace: 'openmail-electron-stub'
        }))
        builder.onLoad({ filter: /.*/, namespace: 'openmail-electron-stub' }, () => ({
          loader: 'js',
          contents: `
class TestWindow {
  isDestroyed() { return false }
  get webContents() {
    return { send: (channel, payload) => globalThis.__openmailPermissionTest.events.push({ channel, payload }) }
  }
}
TestWindow.getAllWindows = () => [new TestWindow()]
exports.BrowserWindow = TestWindow
exports.shell = {
  openExternal: async (url) => { globalThis.__openmailPermissionTest.shellCalls.push(url) }
}
`
        }))
      }
    }
  ]
})
if (result.errors.length > 0) {
  throw new Error(result.errors.map((error) => error.text).join('\n'))
}

const module = { exports: {} }
new Function('module', 'exports', 'require', '__filename', '__dirname', result.outputFiles[0].text)(
  module,
  module.exports,
  require,
  join(ROOT, 'scripts/check-permissions.cjs'),
  ROOT
)

const production = module.exports
const {
  clearLocalNetworkLookupCache,
  classifyMailSyncFailure,
  getPermissionSnapshot,
  initPermissionConsent,
  hostNeedsLocalNetworkPermission,
  isLocalNetworkAddress,
  isPermissionDeniedError,
  openPermissionSettings,
  resetPermissionGateForTests,
  respondToPermission,
  runAsBackground,
  setPermissionRuntimeForTests,
  withKeychainPermission,
  withLocalNetworkPermission,
  withLocalNetworkUrlPermission,
  withOneTimePermission
} = production

const flush = () => new Promise((resolvePromise) => setTimeout(resolvePromise, 0))

function reset({ platform = 'darwin', macosVersion = '15.0' } = {}) {
  resetPermissionGateForTests()
  setPermissionRuntimeForTests({ platform, macosVersion })
  events.length = 0
  shellCalls.length = 0
  clearLocalNetworkLookupCache()
}

function pending(kind) {
  return getPermissionSnapshot().pending.find((prompt) => prompt.kind === kind)
}

async function rejected(task) {
  try {
    await task()
  } catch (error) {
    return error
  }
  throw new Error('Expected permission rejection')
}

async function checkStateMachine() {
  reset()
  let workRuns = 0
  const work = runAsBackground(() =>
    withKeychainPermission('mail', async () => {
      workRuns += 1
      return 'mail-ready'
    })
  )
  await flush()
  const prompt = pending('keychain')
  assert.equal(prompt?.mode, 'background')
  assert.equal(prompt?.copy, 'mail')
  assert.equal(getPermissionSnapshot().statuses.keychain, 'prompting')
  assert.equal(workRuns, 0, 'background work must wait for permission')
  assert.ok(
    events.some(
      ({ channel, payload }) => channel === 'permissions:changed' && payload.pending.length === 1
    )
  )

  respondToPermission(prompt.id, 'allow')
  assert.equal(await work, 'mail-ready')
  assert.equal(workRuns, 1)
  assert.equal(getPermissionSnapshot().statuses.keychain, 'allowed')

  const repeated = await withKeychainPermission('mailUpdate', async () => 'cached')
  assert.equal(repeated, 'cached')
  assert.equal(pending('keychain'), undefined, 'an allowed session should not re-prompt')

  reset()
  let coalesced = 0
  const first = withKeychainPermission('mail', async () => {
    coalesced += 1
    return 1
  })
  const second = withKeychainPermission('mailUpdate', async () => {
    coalesced += 1
    return 2
  })
  await flush()
  const shared = getPermissionSnapshot().pending.filter((item) => item.kind === 'keychain')
  assert.equal(shared.length, 1, 'accounts waiting on the same permission should share one prompt')
  respondToPermission(shared[0].id, 'allow')
  assert.deepEqual(await Promise.all([first, second]), [1, 2])
  assert.equal(coalesced, 2)

  reset()
  let deniedRuns = 0
  const denied = withKeychainPermission('mailSend', async () => {
    deniedRuns += 1
    return 'never'
  })
  await flush()
  respondToPermission(pending('keychain').id, 'deny')
  const deniedError = await rejected(() => denied)
  assert.equal(isPermissionDeniedError(deniedError), true)
  assert.equal(deniedRuns, 0)
  assert.equal(classifyMailSyncFailure(deniedError, true), 'permission')

  let backgroundDeniedRuns = 0
  const firstBackground = runAsBackground(() =>
    withKeychainPermission('mail', async () => {
      backgroundDeniedRuns += 1
      return 'never'
    })
  )
  await flush()
  respondToPermission(pending('keychain').id, 'deny')
  await rejected(() => firstBackground)
  const secondBackground = runAsBackground(() =>
    withKeychainPermission('mail', async () => {
      backgroundDeniedRuns += 1
      return 'never'
    })
  )
  await rejected(() => secondBackground)
  assert.equal(backgroundDeniedRuns, 0)
  assert.equal(getPermissionSnapshot().pending.length, 0, 'background denial must not loop prompts')

  let explicitRetryRuns = 0
  const retry = withKeychainPermission('mail', async () => {
    explicitRetryRuns += 1
    return 'retried'
  })
  await flush()
  assert.ok(pending('keychain'), 'an explicit retry should explain the permission again')
  respondToPermission(pending('keychain').id, 'allow')
  assert.equal(await retry, 'retried')
  assert.equal(explicitRetryRuns, 1)

  reset()
  let failureRuns = 0
  const failing = withKeychainPermission('mail', async () => {
    failureRuns += 1
    throw Object.assign(new Error('Keychain denied'), { code: 'EACCES' })
  })
  await flush()
  respondToPermission(pending('keychain').id, 'allow')
  await rejected(() => failing)
  assert.equal(failureRuns, 1)
  assert.equal(getPermissionSnapshot().statuses.keychain, 'denied')
}

async function checkOneTimeAndNetwork() {
  reset()
  let pickerRuns = 0
  const picker = withOneTimePermission('folder', 'deviceSyncFolder', async () => {
    pickerRuns += 1
    return '/tmp/sync'
  })
  await flush()
  assert.equal(pending('folder')?.copy, 'deviceSyncFolder')
  respondToPermission(pending('folder').id, 'allow')
  assert.equal(await picker, '/tmp/sync')
  assert.equal(pickerRuns, 1)
  assert.equal(getPermissionSnapshot().statuses.folder, 'needs')

  const secondPicker = withOneTimePermission('folder', 'deviceSyncFolder', async () => '/tmp/other')
  await flush()
  assert.ok(pending('folder'), 'a fresh folder picker should show the notice again')
  respondToPermission(pending('folder').id, 'deny')
  await rejected(() => secondPicker)
  assert.equal(pickerRuns, 1)

  reset()
  let networkRuns = 0
  const network = withLocalNetworkPermission('mailConnection', 'mail.office.local', async () => {
    networkRuns += 1
    return 'connected'
  })
  await flush()
  assert.equal(pending('localNetwork')?.copy, 'mailConnection')
  assert.equal(networkRuns, 0)
  respondToPermission(pending('localNetwork').id, 'allow')
  assert.equal(await network, 'connected')
  assert.equal(networkRuns, 1)

  const loopback = await withLocalNetworkPermission('mailConnection', '127.0.0.1', async () => {
    networkRuns += 1
    return 'local'
  })
  assert.equal(loopback, 'local')
  assert.equal(networkRuns, 2)
  assert.equal(getPermissionSnapshot().pending.length, 0)

  await rejected(() =>
    withLocalNetworkPermission('mailNetwork', 'mail.office.local', async () => {
      throw new Error('Server became unreachable')
    })
  )
  assert.equal(
    getPermissionSnapshot().statuses.localNetwork,
    'allowed',
    'ordinary connection failure must preserve authorization'
  )

  reset()
  const urlWork = withLocalNetworkUrlPermission(
    'aiTestNetwork',
    'http://192.168.1.20:11434/v1',
    async () => 'ai'
  )
  await flush()
  assert.equal(pending('localNetwork')?.copy, 'aiTestNetwork')
  respondToPermission(pending('localNetwork').id, 'deny')
  await rejected(() => urlWork)

  assert.equal(isLocalNetworkAddress('192.168.1.5'), true)
  assert.equal(isLocalNetworkAddress('10.1.2.3'), true)
  assert.equal(isLocalNetworkAddress('172.16.0.1'), true)
  assert.equal(isLocalNetworkAddress('172.32.0.1'), false)
  assert.equal(isLocalNetworkAddress('169.254.1.2'), true)
  assert.equal(isLocalNetworkAddress('8.8.8.8'), false)
  assert.equal(isLocalNetworkAddress('127.0.0.1'), false)
  assert.equal(isLocalNetworkAddress('fc00::1'), true)
  assert.equal(isLocalNetworkAddress('fe80::1'), true)
  assert.equal(isLocalNetworkAddress('2001:4860:4860::8888'), false)
  assert.equal(await hostNeedsLocalNetworkPermission('printer'), true)
  assert.equal(await hostNeedsLocalNetworkPermission('mail.office.local'), true)
  assert.equal(await hostNeedsLocalNetworkPermission('localhost'), false)
  assert.equal(
    await hostNeedsLocalNetworkPermission('mail.example.test', async () => ['192.168.4.8']),
    true
  )
  assert.equal(
    await hostNeedsLocalNetworkPermission('public.example.test', async () => ['93.184.216.34']),
    false
  )
}

async function checkPlatformsAndSettings() {
  reset({ platform: 'win32', macosVersion: '15.0' })
  assert.equal(getPermissionSnapshot().statuses.keychain, 'unavailable')
  assert.equal(getPermissionSnapshot().statuses.localNetwork, 'unavailable')
  let ran = false
  await withKeychainPermission('mail', async () => {
    ran = true
    return null
  })
  assert.equal(ran, true, 'Windows does not show a macOS Keychain prompt')
  assert.equal(getPermissionSnapshot().statuses.folder, 'needs')

  reset({ platform: 'darwin', macosVersion: '14.6' })
  assert.equal(getPermissionSnapshot().statuses.localNetwork, 'unavailable')
  assert.equal(getPermissionSnapshot().statuses.keychain, 'needs')

  reset()
  await openPermissionSettings('contacts')
  await openPermissionSettings('localNetwork')
  assert.deepEqual(shellCalls, [
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork'
  ])
}

try {
  await checkStateMachine()
  const dir = mkdtempSync(join(tmpdir(), 'openmail-consent-'))
  try {
    const path = join(dir, 'consent.json')
    reset()
    initPermissionConsent(path)
    const first = withKeychainPermission('mail', () => 'authorized')
    await flush()
    respondToPermission(pending('keychain').id, 'allow')
    assert.equal(await first, 'authorized')
    reset()
    initPermissionConsent(path)
    assert.equal(
      await runAsBackground(() => withKeychainPermission('mail', () => 'received')),
      'received'
    )
    assert.equal(getPermissionSnapshot().pending.length, 0)
    console.log('Keychain consent survives restart without a confirmation.')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  await checkOneTimeAndNetwork()
  await checkPlatformsAndSettings()
  console.log(
    'permissions: keychain, one-time folder/log notices, local-network classification, coalescing, denial recovery, platform support, and system-settings routing passed offline'
  )
} finally {
  resetPermissionGateForTests()
}
