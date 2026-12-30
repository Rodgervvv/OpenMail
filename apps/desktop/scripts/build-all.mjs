#!/usr/bin/env node
/**
 * Unified packaging for OpenMail — macOS (Apple Silicon + Intel) and Windows
 * (x64 + ARM64), from one command.
 *
 *   node scripts/build-all.mjs                 # both platforms, all arches
 *   node scripts/build-all.mjs --platform=mac  # macOS only
 *   node scripts/build-all.mjs --platform=win  # Windows only
 *   node scripts/build-all.mjs --platform=mac --arch=x64
 *   node scripts/build-all.mjs --prepare-release
 *                                              # release build; no upload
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
 * - Without .signing/release.env the Mac build is ad-hoc signed and
 *   un-notarized. Windows builds are unsigned; release builds require an
 *   Authenticode certificate, though signing cannot guarantee SmartScreen or
 *   antivirus reputation outcomes.
 * - The host's own native binaries are restored before the script exits,
 *   so `npm run dev` keeps working afterwards.
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
// This app lives in apps/desktop and its build inputs are relative to that
// directory. Release credentials stay at the repository root for OpenMail
// releases.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = resolve(ROOT, '..', '..')
const OUT_DIR = join(ROOT, 'release')
const CONTACTS_DIR = join(ROOT, 'native/mac-contacts-native')
const SIGNING_ENV = join(REPO_ROOT, '.signing/release.env')

const MAC_TARGETS = ['dmg', 'zip']
const ARCHES = ['arm64', 'x64']

const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function fail(message) {
  console.error(`[build-all] ${message}`)
  process.exit(1)
}

function usage() {
  console.log(
    'usage: node scripts/build-all.mjs [--platform=all|mac|win] [--arch=arm64|x64] [--publish|--prepare-release]'
  )
}

function parseArgs(argv) {
  const opts = { platform: 'all', arch: null, prepareRelease: false, publish: false }
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') {
      usage()
      process.exit(0)
    }
    if (raw === '--publish') {
      opts.publish = true
      continue
    }
    if (raw === '--prepare-release') {
      opts.prepareRelease = true
      continue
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
  if (opts.arch != null && opts.platform !== 'mac') {
    fail(
      '--arch is supported only for macOS; the Windows installer must contain both x64 and ARM64'
    )
  }
  return opts
}

function run(cmd, args, options = {}) {
  const cwd = options.cwd ?? ROOT
  console.log(`\n$ ${cmd} ${args.join(' ')}`)
  const result = spawnSync(cmd, args, {
    cwd,
    // Node 18+ refuses to spawn .cmd/.bat without a shell on Windows (EINVAL).
    shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd),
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
  if (opts.platform !== 'mac') flags.push('--win')
  return flags
}

function compile() {
  console.log('\n==> compiling (npm run build: typecheck + electron-vite build)')
  run(NPM, ['run', 'build'])
}

/**
 * Parse `.signing/release.env` when present — `release.sh` sources it too, so
 * one file drives both this script and the signed release flow.
 * Recognizes `KEY=VALUE`, optional `export`, quotes and `#` comments.
 */
function loadSigningEnv(opts) {
  const vars = {}
  const content = existsSync(SIGNING_ENV) ? readFileSync(SIGNING_ENV, 'utf8') : ''
  for (const raw of content.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match) continue
    let value = match[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    vars[match[1]] = value
  }
  for (const key of ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'WIN_CSC_THUMBPRINT']) {
    if (process.env[key] != null) vars[key] = process.env[key]
  }
  if (opts.platform === 'win') {
    for (const key of Object.keys(vars)) {
      if (key.startsWith('CSC_') || key.startsWith('APPLE_')) delete vars[key]
    }
  }
  if (opts.platform === 'mac') {
    for (const key of Object.keys(vars)) {
      if (key.startsWith('WIN_CSC_')) delete vars[key]
    }
  }
  if (!Object.keys(vars).length) return null
  const hasCert = Boolean(vars.CSC_LINK || vars.CSC_NAME)
  const hasNotaryAppleId = Boolean(
    vars.APPLE_ID && vars.APPLE_APP_SPECIFIC_PASSWORD && vars.APPLE_TEAM_ID
  )
  const hasNotaryApiKey = Boolean(
    vars.APPLE_API_KEY && vars.APPLE_API_KEY_ID && vars.APPLE_API_ISSUER
  )
  const hasNotaryKeychain = Boolean(vars.APPLE_KEYCHAIN_PROFILE)
  const hasNotary = hasNotaryAppleId || hasNotaryApiKey || hasNotaryKeychain
  const hasWindowsCert = Boolean(vars.WIN_CSC_LINK || vars.WIN_CSC_THUMBPRINT)
  const isReleaseBuild = opts.publish || opts.prepareRelease
  // `.signing/release.env` lives at the repository root, so paths written as
  // `.signing/foo.pfx` are relative to the repo root (not apps/desktop).
  for (const key of ['CSC_LINK', 'WIN_CSC_LINK', 'APPLE_API_KEY']) {
    const value = vars[key]
    if (!value || value.startsWith('http') || value.startsWith('data:')) continue
    const candidate = resolve(REPO_ROOT, value)
    if (existsSync(candidate)) vars[key] = candidate
  }
  console.log(
    `  certificate: ${hasCert ? 'yes' : 'no'}   notarization: ${
      hasNotary ? 'yes' : isReleaseBuild ? 'missing' : 'no'
    }   windows certificate: ${hasWindowsCert ? 'yes' : 'no'}`
  )
  if (isReleaseBuild && (vars.CSC_LINK || vars.CSC_NAME) && !hasNotary) {
    throw new Error(
      'A release build with signing credentials requires complete notarization credentials'
    )
  }
  if (vars.WIN_CSC_THUMBPRINT) {
    if (vars.WIN_CSC_LINK) fail('Choose one of WIN_CSC_LINK and WIN_CSC_THUMBPRINT')
    if (process.platform !== 'win32') fail('WIN_CSC_THUMBPRINT requires a Windows signing host')
    if (!/^[0-9a-f]{40}$/i.test(vars.WIN_CSC_THUMBPRINT)) {
      fail('WIN_CSC_THUMBPRINT must contain 40 hexadecimal characters')
    }
  }
  if (vars.WIN_CSC_KEY_PASSWORD && !vars.WIN_CSC_LINK) {
    fail('WIN_CSC_KEY_PASSWORD requires WIN_CSC_LINK')
  }
  if (
    vars.WIN_CSC_LINK &&
    /\.(pfx|p12)$/i.test(vars.WIN_CSC_LINK) &&
    !existsSync(vars.WIN_CSC_LINK)
  ) {
    fail('WIN_CSC_LINK points to a missing certificate file')
  }
  return vars
}

function packageEverything(opts, signing) {
  const cli = join(ROOT, 'node_modules/electron-builder/cli.js')
  if (!existsSync(cli)) fail('electron-builder is not installed')
  const publishMode = opts.publish ? '--publish=always' : '--publish=never'
  const args = [
    cli,
    // `--publish` uploads directly. `--prepare-release` validates and packages
    // the same release inputs but leaves release.sh to upload only after local
    // artifact checks pass. A plain `npm run dist` never uploads anything.
    publishMode,
    `--config.directories.output=${OUT_DIR}`,
    ...platformFlags(opts)
  ]
  const env = {}
  if (
    opts.platform !== 'win' &&
    !signing?.CSC_LINK &&
    !signing?.CSC_NAME &&
    (opts.publish || opts.prepareRelease)
  ) {
    fail('signed release credentials require a macOS Developer ID certificate')
  }
  if (signing) Object.assign(env, signing)
  if (opts.platform !== 'win' && !signing?.CSC_LINK && !signing?.CSC_NAME) {
    // No credentials: ad-hoc sign every Mac arch with the hardened runtime.
    // (Without this x64 ships unsigned while arm64 gets an ad-hoc fallback.)
    // Auto-discovery stays off so the local Apple *Development* certificate
    // is never used for a release build.
    env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
    args.push('--config.mac.identity=-')
  }
  if (opts.platform !== 'mac') {
    env.WIN_CSC_LINK = signing?.WIN_CSC_LINK ?? ''
    env.WIN_CSC_KEY_PASSWORD = signing?.WIN_CSC_KEY_PASSWORD ?? ''
    if (signing?.WIN_CSC_THUMBPRINT) {
      args.push(`--config.win.signtoolOptions.certificateSha1=${signing.WIN_CSC_THUMBPRINT}`)
    }
    if (signing?.WIN_CSC_LINK || signing?.WIN_CSC_THUMBPRINT) {
      args.push('--config.win.forceCodeSigning=true')
    }
  }
  run(process.execPath, args, { env })
}

/**
 * Verify the Mac bundles electron-builder produced: every bundle must pass
 * `codesign --verify --deep --strict`, and with credentials present it must
 * actually carry a Developer ID signature (not the ad-hoc fallback).
 */
function verifyMacApps(macSigned) {
  if (process.platform !== 'darwin') return
  const apps = [
    ['mac-arm64', join(OUT_DIR, 'mac-arm64/OpenMail.app')],
    ['mac-x64', join(OUT_DIR, 'mac/OpenMail.app')]
  ].filter(([, path]) => existsSync(path))
  if (apps.length === 0) return
  console.log('\n==> verifying macOS code signatures')
  for (const [label, appPath] of apps) {
    const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', appPath], {
      encoding: 'utf8'
    })
    if (verify.status !== 0) {
      fail(`${label}: codesign verification failed\n${verify.stderr ?? ''}`)
    }
    const info = spawnSync('codesign', ['--display', '--verbose=4', appPath], {
      encoding: 'utf8'
    })
    const output = `${info.stdout ?? ''}${info.stderr ?? ''}`
    // codesign prints `flags=0x10002(adhoc,runtime)` — the ad-hoc marker sits
    // inside the parentheses, and a Developer ID build also prints
    // `Authority=Developer ID Application: …`.
    const flags = output.match(/flags=([^\n]+)/)?.[1]?.trim() ?? ''
    const authorities = [...output.matchAll(/Authority=([^\n]+)/g)].map((match) => match[1].trim())
    const developerId = authorities.find((authority) =>
      authority.startsWith('Developer ID Application:')
    )
    const identity = developerId ?? authorities[0] ?? '(ad-hoc)'
    const adhoc = output.includes('adhoc')
    if (macSigned && adhoc) {
      fail(`${label}: still ad-hoc signed although credentials were provided`)
    }
    if (macSigned && !developerId) {
      fail(`${label}: expected a Developer ID Application signature, found ${identity}`)
    }
    console.log(`  ${label}: ${identity} — flags=${flags || 'none'}`)
    // A valid signature is not enough. Exercise the packaged application end
    // to end through Playwright with a fresh profile. The smoke checks the
    // packaged renderer, preload bridge, SQLite schema, and clean shutdown.
    // Prefer the host's own bundle; x64 on arm64 may need Rosetta.
    const hostMatches = label === `mac-${process.arch === 'x64' ? 'x64' : 'arm64'}`
    if (hostMatches) {
      const smokeScript = join(ROOT, 'scripts/smoke-packaged.mjs')
      const smoke = spawnSync(process.execPath, [smokeScript, appPath], {
        timeout: 45_000,
        encoding: 'utf8'
      })
      if (smoke.status !== 0) {
        const detail = `${smoke.stdout ?? ''}${smoke.stderr ?? ''}`.trim()
        throw new Error(`${label}: packaged startup smoke failed\n${detail}`)
      }
      console.log(`  ${label}: packaged renderer, preload, SQLite, and shutdown passed`)
    }
  }
}

function printArtifacts() {
  const files = readdirSync(OUT_DIR)
    .filter((name) => /\.(dmg|zip|exe|ya?ml)$/i.test(name))
    .sort()
  console.log('\n=== artifacts ===')
  if (files.length === 0) console.log('  (none — check the log above)')
  for (const name of files) {
    const mb = statSync(join(OUT_DIR, name)).size / 1024 / 1024
    console.log(`  ${name} (${mb.toFixed(0)} MB)`)
  }
}

/**
 * A full build starts from an empty output directory. An architecture-specific
 * build keeps existing artifacts for the other architecture, but removes this
 * target's prior bundle and installers so a failed rebuild cannot leave a
 * stale artifact that looks current.
 */
function prepareOutput(opts) {
  mkdirSync(OUT_DIR, { recursive: true })
  if (opts.arch == null) {
    if (opts.platform === 'all') {
      rmSync(OUT_DIR, { recursive: true, force: true })
      mkdirSync(OUT_DIR, { recursive: true })
    } else if (opts.platform === 'mac') {
      for (const name of ['mac', 'mac-arm64', 'mac-universal']) {
        rmSync(join(OUT_DIR, name), { recursive: true, force: true })
      }
      for (const name of readdirSync(OUT_DIR, { withFileTypes: true })) {
        if (
          /^OpenMail-.*-mac-[^/]+\.(dmg|zip)$/i.test(name.name) ||
          name.name === 'latest-mac.yml'
        ) {
          rmSync(join(OUT_DIR, name.name), { recursive: true, force: true })
        }
      }
    } else {
      for (const name of ['win-unpacked', 'win-arm64-unpacked', 'win-ia32-unpacked']) {
        rmSync(join(OUT_DIR, name), { recursive: true, force: true })
      }
      for (const name of readdirSync(OUT_DIR, { withFileTypes: true })) {
        if (
          /^OpenMail-.*-win-setup\.(exe|exe\.blockmap)$/i.test(name.name) ||
          name.name === 'latest.yml'
        ) {
          rmSync(join(OUT_DIR, name.name), { recursive: true, force: true })
        }
      }
      for (const name of readdirSync(OUT_DIR)) {
        if (/^openmail-.*-(x64|arm64)\.nsis\.7z$/i.test(name)) {
          rmSync(join(OUT_DIR, name), { force: true })
        }
      }
    }
    return
  }

  const appDir = {
    arm64: join(OUT_DIR, 'mac-arm64'),
    x64: join(OUT_DIR, 'mac')
  }[opts.arch]
  rmSync(appDir, { recursive: true, force: true })

  for (const name of readdirSync(OUT_DIR)) {
    const matchesArtifactSuffix =
      /\.(dmg|zip|exe)\.blockmap$/i.test(name) || /\.(dmg|zip|exe)$/i.test(name)
    if (!matchesArtifactSuffix || !name.includes(`.${opts.arch}.`)) continue
    rmSync(join(OUT_DIR, name), { force: true })
  }
}

/**
 * electron-builder emits a manifest only for the architecture requested by an
 * incremental build. Rebuild it from every preserved Mac artifact so an
 * arm64-then-x64 sequence still publishes one complete dual-architecture
 * update manifest.
 */
function writeCompleteMacManifest(opts) {
  if (opts.platform === 'win') return
  const packageJson = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const artifacts = readdirSync(OUT_DIR)
    .filter((name) => /^OpenMail-.*-mac-(arm64|x64)\.(dmg|zip)$/i.test(name))
    .sort((left, right) => {
      const extensionOrder = Number(left.endsWith('.zip')) - Number(right.endsWith('.zip'))
      return extensionOrder || left.localeCompare(right)
    })
    .map((name) => ({
      url: name,
      sha512: createHash('sha512')
        .update(readFileSync(join(OUT_DIR, name)))
        .digest('base64'),
      size: statSync(join(OUT_DIR, name)).size
    }))
  if (artifacts.length === 0) return

  const preferredArch = opts.arch ?? (process.arch === 'x64' ? 'x64' : 'arm64')
  const preferredPath =
    artifacts.find((artifact) => artifact.url.includes(`-mac-${preferredArch}.zip`))?.url ??
    artifacts.find((artifact) => artifact.url.endsWith('.zip'))?.url ??
    artifacts[0].url
  const preferred = artifacts.find((artifact) => artifact.url === preferredPath) ?? artifacts[0]
  const manifest = [
    `version: ${packageJson.version}`,
    'files:',
    ...artifacts.flatMap((artifact) => [
      `  - url: ${artifact.url}`,
      `    sha512: ${artifact.sha512}`,
      `    size: ${artifact.size}`
    ]),
    `path: ${preferred.url}`,
    `sha512: ${preferred.sha512}`,
    `releaseDate: '${new Date().toISOString()}'`,
    ''
  ].join('\n')
  writeFileSync(join(OUT_DIR, 'latest-mac.yml'), manifest)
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

  const isReleaseBuild = opts.publish || opts.prepareRelease
  const targetsMac = opts.platform !== 'win'
  const targetsWin = opts.platform !== 'mac'
  // `.signing/release.env` drives both platforms. Reading it on every host is
  // what lets a Windows build pick up WIN_CSC_LINK (it used to be loaded on
  // macOS only, so Windows artifacts were always shipped unsigned).
  const signing = loadSigningEnv(opts)
  const macSigned = Boolean(signing?.CSC_LINK || signing?.CSC_NAME)
  if (!macSigned && targetsMac) {
    console.log(
      '\n==> no .signing/release.env — Mac builds are ad-hoc signed (Gatekeeper still warns on first launch)'
    )
  }
  const windowsSigned = Boolean(signing?.WIN_CSC_LINK || signing?.WIN_CSC_THUMBPRINT)
  if (!windowsSigned && targetsWin) {
    console.log(
      '==> Windows build: unsigned installer (Windows may show an unknown-publisher prompt)'
    )
  }
  if (targetsWin && isReleaseBuild && !windowsSigned) {
    fail(
      'Windows release builds require Authenticode signing. Configure WIN_CSC_LINK or WIN_CSC_THUMBPRINT. See .signing/release.env.example.'
    )
  }

  let packagingStarted = false
  let failure = null
  try {
    compile()
    prepareOutput(opts)
    packagingStarted = true
    packageEverything(opts, signing)
    if (targetsMac) verifyMacApps(macSigned)
    writeCompleteMacManifest(opts)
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
  if (targetsMac) console.log(`macOS: ${macSigned ? 'Developer ID' : 'ad-hoc'}`)
  if (targetsWin) console.log(`Windows: ${windowsSigned ? 'Authenticode' : 'unsigned local build'}`)
}

main()
