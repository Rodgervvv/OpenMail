#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

/**
 * Exercises the production updater decision code with Electron stubs. This is
 * deliberately offline: it covers state routing and signature classification,
 * not a real update download or software installation.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const source = readFileSync(join(ROOT, 'src/main/auto-updater.ts'), 'utf8')
const result = await build({
  entryPoints: [join(ROOT, 'src/main/auto-updater.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'electron-stubs',
      setup(bundle) {
        const stubs = {
          electron: `
            module.exports = {
              app: { isPackaged: true, getPath: () => '/stub/OpenMail' },
              BrowserWindow: { getAllWindows: () => [] },
              shell: { showItemInFolder: () => {} }
            }
          `,
          'electron-log/main':
            'module.exports = { default: { info() {}, error() {}, transports: { file: {} } } }',
          'electron-updater': `
            module.exports = {
              autoUpdater: {
                quitAndInstall() {},
                checkForUpdates() { return Promise.resolve(null) },
                checkForUpdatesAndNotify() { return Promise.resolve(null) },
                on() {}
              }
            }
          `
        }
        bundle.onResolve(
          { filter: /^(electron|electron-log\/main|electron-updater)$/ },
          (args) => ({
            path: args.path,
            namespace: 'electron-stub'
          })
        )
        bundle.onLoad({ filter: /.*/, namespace: 'electron-stub' }, (args) => ({
          contents: stubs[args.path],
          loader: 'js'
        }))
      }
    }
  ]
})

const module = { exports: {} }
new Function('module', 'exports', 'require', result.outputFiles[0].text)(
  module,
  module.exports,
  require
)
const { classifyUpdateDownload, decideUpdateAction, needsManualInstall } = module.exports

assertEqual(
  'unpackaged app ignores install',
  decideUpdateAction('darwin', false, { status: 'downloaded', manualInstall: true }),
  { kind: 'ignore' }
)
assertEqual(
  'Windows download-race reaches installer',
  decideUpdateAction('win32', true, { status: 'idle' }),
  {
    kind: 'install'
  }
)
assertEqual(
  'macOS download-race waits for state',
  decideUpdateAction('darwin', true, { status: 'idle' }),
  {
    kind: 'ignore'
  }
)
assertEqual(
  'manual update selects exact downloaded file',
  decideUpdateAction('darwin', true, {
    status: 'downloaded',
    manualInstall: true,
    downloadedFile: '/tmp/OpenMail.zip'
  }),
  { kind: 'manual', file: '/tmp/OpenMail.zip' }
)
assertEqual(
  'Developer ID update installs through the updater',
  decideUpdateAction('darwin', true, { status: 'downloaded' }),
  { kind: 'install' }
)
assertEqual(
  'manual download records the updater path',
  classifyUpdateDownload({ version: '2.1.0', downloadedFile: '/tmp/OpenMail.zip' }, true),
  {
    status: 'downloaded',
    version: '2.1.0',
    manualInstall: true,
    downloadedFile: '/tmp/OpenMail.zip'
  }
)
assertEqual(
  'automatic download does not expose a file path',
  classifyUpdateDownload({ version: '2.1.0', downloadedFile: '/tmp/ignored.zip' }, false),
  { status: 'downloaded', version: '2.1.0' }
)
assertEqual(
  'Developer ID authority is eligible for the automatic branch',
  needsManualInstall(
    'darwin',
    true,
    () => 'Authority=Developer ID Application: Example Team (TEAMID)'
  ),
  false
)
assertEqual(
  'ad-hoc signature requires manual install',
  needsManualInstall('darwin', true, () => 'Signature=adhoc'),
  true
)
assertEqual(
  'codesign failure requires manual install',
  needsManualInstall('darwin', true, () => {
    throw new Error('codesign unavailable')
  }),
  true
)
assertEqual(
  'Windows never uses the macOS signature branch',
  needsManualInstall('win32', true, () => ''),
  false
)
assertEqual(
  'development build never uses the signature branch',
  needsManualInstall('darwin', false, () => ''),
  false
)

if (!source.includes('setState(classifyUpdateDownload(info, manualInstall))')) {
  throw new Error('update-downloaded handler no longer persists classified update metadata')
}
if (!source.includes('decideUpdateAction(process.platform, app.isPackaged, state)')) {
  throw new Error('quitAndInstallUpdate no longer routes through decideUpdateAction')
}
if (!source.includes('Squirrel.Mac refuses ad-hoc or development-signed code')) {
  throw new Error('the updater no longer documents its signature-only install gate')
}

console.log(
  'updater: state routing and the signature-only macOS install gate passed with Electron stubs; notarization/Gatekeeper and real installs remain unverified'
)

function assertEqual(name, actual, expected) {
  const actualJson = JSON.stringify(actual)
  const expectedJson = JSON.stringify(expected)
  if (actualJson !== expectedJson) {
    throw new Error(`${name}: expected ${expectedJson}, got ${actualJson}`)
  }
}
