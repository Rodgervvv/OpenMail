#!/usr/bin/env node
/**
 * MCP service end-to-end backend regression.
 *
 * Builds scripts/mcp-backend-check.ts into a temporary bundle and executes it inside
 * Electron's Node runtime (ELECTRON_RUN_AS_NODE=1) so native modules (better-sqlite3)
 * and production main-process code run unchanged against:
 *   - a fresh temporary userData directory under os.tmpdir()
 *   - reversible base64 safeStorage stubs (no Keychain prompts or real credentials)
 *   - an in-process fake IMAP/SMTP server bound to 127.0.0.1
 *   - the real built out/main/mcp-bridge.js spawned over stdio
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { assetStubPlugin } from './esbuild-asset-stub.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bridgePath = join(ROOT, 'out/main/mcp-bridge.js')
if (!existsSync(bridgePath)) {
  throw new Error(
    'out/main/mcp-bridge.js not found. Run `npm run build` or `npm run check:mcp` first.'
  )
}

const dir = mkdtempSync(join(tmpdir(), 'openmail-mcp-check-'))
const userData = join(dir, 'user-data')
mkdirSync(userData, { recursive: true })
if (!userData.startsWith(tmpdir()) || userData.includes('Application Support')) {
  throw new Error(`Unsafe test userData path: ${userData}`)
}

// Place bundle under node_modules/.cache so external CommonJS/ESM deps resolve normally.
const cacheDir = join(ROOT, 'node_modules/.cache/openmail-mcp-check')
mkdirSync(cacheDir, { recursive: true })
const bundlePath = join(cacheDir, `backend-check-${process.pid}.cjs`)
const stubPath = join(dir, 'electron-stub.cjs')
const runnerPath = join(dir, 'run-backend.cjs')

const electronStubSource = `
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const userData = process.env.OPENMAIL_MCP_TEST_USERDATA
if (!userData || !userData.startsWith(os.tmpdir())) {
  throw new Error('Refusing to run without an isolated temp OPENMAIL_MCP_TEST_USERDATA')
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true })
  return p
}

const pathMap = {
  home: path.join(userData, 'fake-home'),
  appData: path.join(userData, 'fake-app-data'),
  userData,
  temp: path.join(userData, 'tmp'),
  logs: path.join(userData, 'logs'),
  documents: path.join(userData, 'documents'),
  downloads: path.join(userData, 'downloads'),
  desktop: path.join(userData, 'desktop'),
  exe: process.execPath
}

class NoopEmitter {
  on() { return this }
  once() { return this }
  off() { return this }
  removeListener() { return this }
  removeAllListeners() { return this }
  emit() { return false }
}

const app = {
  isPackaged: false,
  commandLine: { appendSwitch() {} },
  getPath(name) { return ensureDir(pathMap[name] || path.join(userData, String(name))) },
  setPath(name, p) { pathMap[name] = p },
  getVersion: () => '3.0.0',
  getName: () => 'OpenMail',
  setName() {},
  getLocale: () => 'zh-CN',
  getSystemLocale: () => 'zh-CN',
  isReady: () => true,
  whenReady: async () => {},
  on() {},
  once() {},
  removeListener() {},
  quit() {},
  exit() {},
  focus() {},
  hide() {},
  show() {},
  setAppUserModelId() {},
  setBadgeCount: () => true,
  getBadgeCount: () => 0,
  isDefaultProtocolClient: () => false,
  setAsDefaultProtocolClient: () => true,
  getLoginItemSettings: () => ({ openAtLogin: false }),
  setLoginItemSettings() {},
  dock: { setIcon() {}, show() {}, hide() {}, bounce() {} }
}

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from('openmail-test:' + String(value), 'utf8'),
  decryptString: (buf) => {
    const s = Buffer.from(buf).toString('utf8')
    return s.startsWith('openmail-test:') ? s.slice('openmail-test:'.length) : s
  },
  getSelectedStorageBackend: () => 'basic_text'
}

class FakeBrowserWindow extends NoopEmitter {
  constructor() {
    super()
    this.webContents = {
      send() {},
      on() {},
      once() {},
      setWindowOpenHandler() {},
      executeJavaScript: async () => null,
      isDestroyed: () => false,
      openDevTools() {}
    }
  }
  static getAllWindows() { return [] }
  static getFocusedWindow() { return null }
  static fromId() { return null }
  async loadURL() {}
  async loadFile() {}
  show() {}
  hide() {}
  focus() {}
  close() {}
  destroy() {}
  isDestroyed() { return true }
  isVisible() { return false }
  isMinimized() { return false }
  minimize() {}
  restore() {}
  maximize() {}
  setBounds() {}
  getBounds() { return { x: 0, y: 0, width: 1200, height: 800 } }
  setTitle() {}
  setIcon() {}
  flashFrame() {}
}

const ipcMain = Object.assign(new NoopEmitter(), {
  handle() {},
  removeHandler() {}
})

const nativeImage = {
  createFromPath: () => ({ isEmpty: () => true, resize() { return this }, setTemplateImage() {}, addRepresentation() {}, toDataURL: () => '' }),
  createFromDataURL: () => ({ isEmpty: () => true, resize() { return this }, setTemplateImage() {}, toDataURL: () => '' }),
  createEmpty: () => ({ isEmpty: () => true, resize() { return this }, setTemplateImage() {}, toDataURL: () => '' })
}

module.exports = {
  app,
  safeStorage,
  BrowserWindow: FakeBrowserWindow,
  ipcMain,
  nativeImage,
  nativeTheme: { themeSource: 'system', shouldUseDarkColors: false, on() {} },
  Menu: { buildFromTemplate: () => ({ popup() {}, closePopup() {} }), setApplicationMenu() {}, getApplicationMenu: () => null },
  MenuItem: class {},
  Tray: class extends NoopEmitter { setToolTip() {} setContextMenu() {} destroy() {} setImage() {} popUpContextMenu() {} },
  shell: { openExternal: async () => {}, openPath: async () => '', showItemInFolder() {}, trashItem: async () => {} },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: async () => ({ response: 0 }),
    showErrorBox() {}
  },
  systemPreferences: { getAccentColor: () => '000000ff', getMediaAccessStatus: () => 'not-determined', isTrustedAccessibilityClient: () => false },
  net: { isOnline: () => true, fetch: (...args) => globalThis.fetch(...args), on() {} },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getPrimaryDisplay: () => ({ workAreaSize: { width: 1440, height: 900 } }), on() {} },
  session: { defaultSession: { webRequest: { onBeforeSendHeaders() {}, onHeadersReceived() {} }, setPermissionRequestHandler() {}, clearStorageData: async () => {} } },
  clipboard: { writeText() {}, readText: () => '' },
  powerMonitor: new NoopEmitter(),
  Notification: class { static isSupported() { return false } show() {} on() {} }
}
`

const runnerSource = `
const Module = require('node:module')
const { pathToFileURL } = require('node:url')
const origResolve = Module._resolveFilename
Module._resolveFilename = function(request, parent, ...rest) {
  if (request === 'electron') return process.env.OPENMAIL_ELECTRON_STUB
  return origResolve.call(this, request, parent, ...rest)
}
const { app } = require('electron')
app.setPath('userData', process.env.OPENMAIL_MCP_TEST_USERDATA)

async function main() {
  const { startFakeMailServer } = await import(pathToFileURL(process.env.OPENMAIL_FAKE_SCRIPT).href)
  const fake = await startFakeMailServer()
  let code = 0
  try {
    const mod = require(process.env.OPENMAIL_MCP_BUNDLE)
    await mod.runBackendChecks(fake, process.env.OPENMAIL_MCP_BRIDGE)
    console.log('ALL MCP BACKEND CHECKS PASSED')
  } catch (err) {
    code = 1
    console.error('\\nMCP BACKEND CHECK FAILED:', err && err.stack ? err.stack : err)
  } finally {
    try { await fake.close() } catch {}
  }
  process.exit(code)
}
main()
`

try {
  writeFileSync(stubPath, electronStubSource)
  writeFileSync(runnerPath, runnerSource)

  await build({
    entryPoints: [join(ROOT, 'scripts/mcp-backend-check.ts')],
    outfile: bundlePath,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'warning',
    external: ['electron', 'better-sqlite3', '@openmail/mac-contacts-native'],
    plugins: [assetStubPlugin()]
  })

  const executable =
    process.platform === 'darwin'
      ? join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
      : process.platform === 'win32'
        ? join(ROOT, 'node_modules/electron/dist/electron.exe')
        : join(ROOT, 'node_modules/electron/dist/electron')

  const result = spawnSync(executable, [runnerPath], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      OPENMAIL_AGENT: '1',
      OPENMAIL_MCP_TEST_USERDATA: userData,
      ...(process.env.OPENMAIL_MCP_DEBUG === '1' ? { OPENMAIL_MCP_DEBUG: '1' } : {}),
      OPENMAIL_ELECTRON_STUB: stubPath,
      OPENMAIL_MCP_BUNDLE: bundlePath,
      OPENMAIL_FAKE_SCRIPT: join(ROOT, 'scripts/mcp-fake-mail-servers.mjs'),
      OPENMAIL_MCP_BRIDGE: bridgePath
    }
  })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
} finally {
  rmSync(bundlePath, { force: true })
  if (process.env.OPENMAIL_MCP_KEEP_TMP === '1') {
    console.log(`Kept temp directory: ${dir}`)
  } else {
    rmSync(dir, { recursive: true, force: true })
  }
}
