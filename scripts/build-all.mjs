#!/usr/bin/env node
/**
 * Unified packaging for OpenMail — macOS (Apple Silicon + Intel) and Windows
 * (x64 + ARM64), from one command.
 *
 *   node scripts/build-all.mjs                 # both platforms, all arches
 *   node scripts/build-all.mjs --platform=mac  # macOS only
 *   node scripts/build-all.mjs --platform=win  # Windows only
 *   node scripts/build-all.mjs --arch=x64      # narrow to one architecture
 *
 * Output (release/):
 *   OpenMail-<version>-mac-arm64.dmg / OpenMail-<version>-mac-x64.dmg
 *   OpenMail-<version>-mac-arm64.zip / OpenMail-<version>-mac-x64.zip
 *   OpenMail-<version>-win-setup.exe   one NSIS installer covering x64 + ARM64
 *                                      (picks the right app at install time)
 *
 * Cross-build notes:
 * - Windows builds from macOS need neither Wine nor a Windows machine:
 *   electron-builder edits PE resources with its bundled app-builder and
 *   extracts the uninstaller with a pure-JS reader.
 * - better-sqlite3 is swapped for its upstream Electron-ABI prebuild per
 *   (platform, arch) — see scripts/before-build.cjs.
 * - The Contacts add-on (native/mac-contacts-native) is Objective-C++ and
 *   macOS-only: electron-builder compiles it per Mac arch and the Windows
 *   bundle excludes it (the runtime never touches it off macOS).
 * - Without .signing/release.env the Mac build is unsigned and un-notarized;
 *   ./release.sh remains the signed release path. Windows is unsigned too,
 *   so SmartScreen shows its usual first-run prompt.
 * - The host's own native binaries are restored before the script exits,
 *   so `npm run dev` keeps working afterwards.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'release')
const CONTACTS_DIR = join(ROOT, 'native/mac-contacts-native')

const MAC_TARGETS = ['dmg', 'zip']
const WIN_TARGETS = ['nsis']
const ARCHES = ['arm64', 'x64']

const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function fail(message) {
  console.error(`[build-all] ${message}`)
  process.exit(1)
}

function usage() {
  console.log('usage: node scripts/build-all.mjs [--platform=all|mac|win] [--arch=arm64|x64]')
}

function parseArgs(argv) {
  const opts = { platform: 'all', arch: null }
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') {
      usage()
      process.exit(0)
    }
    const [key, value] = raw.split('=')
    if (value == null || value === '') fail(`unknown argument "${raw}"`)
    else if (key === '--platform') opts.platform = value
    else if (key === '--arch') opts.arch = value
    else fail(`unknown argument "${raw}"`)
  }
  if (!['all', 'mac', 'win'].includes(opts.platform)) {
    fail(`--platform must be all, mac or win (got "${opts.platform}")`)
  }
  if (opts.arch != null && !ARCHES.includes(opts.arch)) {
    fail(`--arch must be arm64 or x64 (got "${opts.arch}")`)
  }
  return opts
}

function run(cmd, args, options = {}) {
  const cwd = options.cwd ?? ROOT
  console.log(`\n$ ${cmd} ${args.join(' ')}`)
  const result = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...options.env }
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} exited with code ${result.status}`)
  }
}

function electronVersion() {
  return require('electron/package.json').version
}

function prebuildInstallBin() {
  try {
    return require.resolve('prebuild-install/bin.js', {
      paths: [join(ROOT, 'node_modules/better-sqlite3'), ROOT]
    })
  } catch {
    const nested = join(ROOT, 'node_modules/better-sqlite3/node_modules/prebuild-install/bin.js')
    if (existsSync(nested)) return nested
    throw new Error('prebuild-install is not installed')
  }
}

function installSqlitePrebuild(platform, arch) {
  // Run inside the module: prebuild-install reads the repo from the cwd's
  // package.json, and OpenMail's own repo has no sqlite prebuild releases.
  run(
    process.execPath,
    [
      prebuildInstallBin(),
      '--runtime=electron',
      `--target=${electronVersion()}`,
      `--platform=${platform}`,
      `--arch=${arch}`,
      '--force'
    ],
    { cwd: join(ROOT, 'node_modules/better-sqlite3') }
  )
}

function rebuildContacts(arch) {
  run(
    process.execPath,
    [
      require.resolve('node-gyp/bin/node-gyp.js', { paths: [ROOT] }),
      'rebuild',
      `--arch=${arch}`,
      `--target=${electronVersion()}`,
      '--dist-url=https://electronjs.org/headers',
      '--release'
    ],
    { cwd: CONTACTS_DIR }
  )
}

/** Restore this machine's Electron-ABI binaries after cross-arch packaging. */
function restoreHostNatives() {
  const hostArch = process.arch === 'arm64' ? 'arm64' : 'x64'
  console.log(`\n==> restoring host native modules (${process.platform}-${hostArch})`)
  // The win32 build hides the Contacts symlink from the dependency tree.
  require(join(ROOT, 'scripts/before-build.cjs')).restoreContactsAddon()
  try {
    installSqlitePrebuild(process.platform, hostArch)
  } catch (err) {
    console.warn(`[build-all] warning: could not restore better-sqlite3: ${err.message}`)
  }
  if (process.platform === 'darwin') {
    try {
      rebuildContacts(hostArch)
    } catch (err) {
      console.warn(`[build-all] warning: could not rebuild mac-contacts-native: ${err.message}`)
    }
  }
}

function platformFlags(opts) {
  const flags = []
  if (opts.platform !== 'win') {
    if (opts.arch != null) {
      for (const target of MAC_TARGETS) flags.push(`--mac=${target}:${opts.arch}`)
    } else {
      flags.push('--mac')
    }
  }
  if (opts.platform !== 'mac') {
    if (opts.arch != null) {
      for (const target of WIN_TARGETS) flags.push(`--win=${target}:${opts.arch}`)
    } else {
      flags.push('--win')
    }
  }
  return flags
}

function compile() {
  console.log('\n==> compiling (npm run build: typecheck + electron-vite build)')
  run(NPM, ['run', 'build'])
}

function packageEverything(opts) {
  const cli = join(ROOT, 'node_modules/electron-builder/cli.js')
  if (!existsSync(cli)) fail('electron-builder is not installed')
  const args = [
    cli,
    '--publish=never',
    `--config.directories.output=${OUT_DIR}`,
    ...platformFlags(opts)
  ]
  run(process.execPath, args, { env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' } })
}

function printArtifacts() {
  const files = readdirSync(OUT_DIR)
    .filter((name) => /\.(dmg|zip|exe)$/i.test(name))
    .sort()
  console.log('\n=== artifacts ===')
  if (files.length === 0) console.log('  (none — check the log above)')
  for (const name of files) {
    const mb = statSync(join(OUT_DIR, name)).size / 1024 / 1024
    console.log(`  ${name} (${mb.toFixed(0)} MB)`)
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  console.log('OpenMail packaging')
  console.log(`  host:     ${process.platform}-${process.arch}`)
  console.log(`  electron: ${electronVersion()}`)
  console.log(`  output:   ${OUT_DIR}`)
  console.log(
    `  targets:  ${opts.platform === 'all' ? 'macOS + Windows' : opts.platform}${
      opts.arch ? ` (${opts.arch})` : ' (all architectures)'
    }`
  )
  if (process.platform !== 'darwin' && opts.platform !== 'win') {
    fail('macOS targets can only be built on macOS')
  }

  let packagingStarted = false
  let failure = null
  try {
    compile()
    rmSync(OUT_DIR, { recursive: true, force: true })
    mkdirSync(OUT_DIR, { recursive: true })
    packagingStarted = true
    packageEverything(opts)
  } catch (err) {
    failure = err
    console.error(`\n[build-all] failed: ${err?.message ?? err}`)
  } finally {
    if (packagingStarted) restoreHostNatives()
  }

  if (failure) {
    process.exitCode = 1
    return
  }
  printArtifacts()
  console.log('\nDone. Local macOS/Windows builds are unsigned; ./release.sh is the signed path.')
}

main()
