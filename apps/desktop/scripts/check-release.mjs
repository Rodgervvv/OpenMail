#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Exercise release.sh end to end in a disposable Git repository.
 *
 * Builds are replaced with tiny fixture assets and GitHub is represented by a
 * stateful CLI stub. The real release script controls version bumps, commits,
 * tags, atomic pushes, draft lifecycle, cleanup, and local reset behavior.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RELEASE_SCRIPT = join(ROOT, 'release.sh')
const REAL_NODE = process.execPath
const BASH =
  process.platform === 'win32'
    ? resolve(git('', '--exec-path').trim(), '../../../bin/bash.exe')
    : 'bash'
const TARGET_VERSION = '1.1.0'
const TAG = `v${TARGET_VERSION}`
const ASSETS = [
  `OpenMail-${TARGET_VERSION}-mac-arm64.dmg`,
  `OpenMail-${TARGET_VERSION}-mac-arm64.zip`,
  `OpenMail-${TARGET_VERSION}-mac-x64.dmg`,
  `OpenMail-${TARGET_VERSION}-mac-x64.zip`,
  `OpenMail-${TARGET_VERSION}-win-setup.exe`,
  'latest-mac.yml',
  'latest.yml'
]

const scenarios = [
  { name: 'release-check failure', failAt: 'check', expected: 'fixture check failure' },
  { name: 'build failure', failAt: 'build', expected: 'fixture build failure' },
  { name: 'draft upload failure', failAt: 'upload', expected: 'fixture upload failure' },
  { name: 'draft publish failure', failAt: 'publish', expected: 'fixture publish failure' },
  { name: 'remote asset-set mismatch', failAt: 'assets', expected: 'uploaded assets do not match' },
  { name: 'successful publication', failAt: null }
]

const tempRoot = mkdtempSync(join(tmpdir(), 'openmail-release-check-'))
let failed = false
try {
  for (const scenario of scenarios) {
    const result = runScenario(scenario)
    console.log(`${result ? 'pass' : 'fail'}  ${scenario.name}`)
    if (!result) failed = true
  }
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

if (failed) process.exit(1)

function runScenario(scenario) {
  const work = join(tempRoot, scenario.failAt ?? 'success')
  const remote = join(tempRoot, `${scenario.failAt ?? 'success'}-remote.git`)
  const support = join(tempRoot, `${scenario.failAt ?? 'success'}-support`)
  const bin = join(support, 'bin')
  const ghState = join(support, 'gh-state.json')
  mkdirSync(bin, { recursive: true })
  mkdirSync(join(work, 'apps/desktop/scripts'), { recursive: true })
  mkdirSync(join(work, '.signing'), { recursive: true })

  cpSync(RELEASE_SCRIPT, join(work, 'apps/desktop/release.sh'))
  writeFileSync(
    join(work, 'apps/desktop/package.json'),
    `${JSON.stringify(
      {
        name: 'openmail-release-check',
        version: '1.0.0',
        private: true,
        scripts: { 'check:release': 'node check-release-step.mjs' }
      },
      null,
      2
    )}\n`
  )
  writeFileSync(
    join(work, 'apps/desktop/package-lock.json'),
    `${JSON.stringify(
      {
        name: 'openmail-release-check',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: {
          '': {
            name: 'openmail-release-check',
            version: '1.0.0'
          }
        }
      },
      null,
      2
    )}\n`
  )
  writeFileSync(
    join(work, 'apps/desktop/check-release-step.mjs'),
    `if (process.env.RELEASE_TEST_FAIL === 'check') {
  console.error('fixture check failure')
  process.exit(23)
}\n`
  )
  writeFileSync(join(work, '.signing/release.env'), 'GH_TOKEN=release-check-token\n')
  writeFileSync(join(work, '.gitignore'), 'apps/desktop/release/\n')
  if (scenario.failAt == null) {
    mkdirSync(join(work, 'apps/desktop/release'), { recursive: true })
    writeFileSync(
      join(work, 'apps/desktop/release/latest-mac.yml'),
      `version: ${TARGET_VERSION}\nfiles: []\npath: OpenMail-${TARGET_VERSION}-mac-arm64.zip\n`
    )
  }
  writeFileSync(join(support, 'gh-state.json'), '{"release":null}\n')
  writeSupportScripts(support, bin, ghState)

  git(work, 'init', '-q', '-b', 'main')
  git(work, 'config', 'user.name', 'Release Check')
  git(work, 'config', 'user.email', 'release-check@example.com')
  git(work, 'add', '.')
  git(work, 'commit', '-qm', 'fixture base')
  git('', 'init', '-q', '--bare', remote)
  git(work, 'remote', 'add', 'origin', remote)
  git(work, 'push', '-q', '-u', 'origin', 'main')
  const base = git(work, 'rev-parse', 'HEAD').trim()

  const env = {
    ...process.env,
    PATH: [bin, process.env.PATH].join(delimiter),
    NODE_PATH: join(ROOT, 'node_modules'),
    RELEASE_TEST_FAIL: scenario.failAt ?? '',
    RELEASE_TEST_GH_STATE: ghState,
    RELEASE_TEST_REAL_NODE: REAL_NODE.replaceAll('\\', '/'),
    RELEASE_TEST_BUILD_STUB: join(support, 'build-stub.mjs'),
    RELEASE_TEST_GH_STUB: join(support, 'gh-stub.mjs'),
    GIT_AUTHOR_NAME: 'Release Check',
    GIT_AUTHOR_EMAIL: 'release-check@example.com',
    GIT_COMMITTER_NAME: 'Release Check',
    GIT_COMMITTER_EMAIL: 'release-check@example.com'
  }
  const run = spawnSync(BASH, ['release.sh', TARGET_VERSION], {
    cwd: join(work, 'apps/desktop'),
    env,
    encoding: 'utf8'
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  if (run.error) {
    console.error(`${scenario.name}: ${run.error.message}`)
    return false
  }

  const localHead = git(work, 'rev-parse', 'HEAD').trim()
  const localStatus = git(work, 'status', '--short').trim()
  const localTag = git(work, 'tag', '--list', TAG).trim()
  const remoteHead = git('', '--git-dir', remote, 'rev-parse', 'refs/heads/main').trim()
  const remoteTagResult = spawnSync(
    'git',
    ['--git-dir', remote, 'rev-parse', '--verify', `refs/tags/${TAG}^{}`],
    { encoding: 'utf8' }
  )
  const remoteTag = remoteTagResult.status === 0 ? (remoteTagResult.stdout ?? '').trim() : ''
  const packageState = JSON.parse(readFileSync(join(work, 'apps/desktop/package.json'), 'utf8'))
  const lockState = JSON.parse(readFileSync(join(work, 'apps/desktop/package-lock.json'), 'utf8'))
  const release = JSON.parse(readFileSync(ghState, 'utf8')).release

  if (scenario.failAt == null) {
    const ok =
      run.status === 0 &&
      localHead !== base &&
      remoteHead === localHead &&
      localTag === TAG &&
      remoteTag === localHead &&
      packageState.version === TARGET_VERSION &&
      lockState.version === TARGET_VERSION &&
      release?.draft === false &&
      release?.assets?.length === ASSETS.length
    const residue =
      scenario.failAt == null
        ? expectedSuccessResidue(work, remote)
        : expectedFailureResidue(work, remote)
    if (!ok || !residue) {
      dumpFailure(scenario, output, {
        run,
        localHead,
        remoteHead,
        localTag,
        remoteTag,
        localStatus,
        packageState,
        lockState,
        release,
        residue
      })
    }
    return ok
  }

  const remoteTagExists = remoteTag !== ''
  const ok =
    run.status !== 0 &&
    output.includes(scenario.expected) &&
    localHead === base &&
    remoteHead === base &&
    localStatus === '' &&
    localTag === '' &&
    !remoteTagExists &&
    packageState.version === '1.0.0' &&
    lockState.version === '1.0.0' &&
    release == null
  if (!ok) {
    dumpFailure(scenario, output, {
      run,
      localHead,
      remoteHead,
      localStatus,
      localTag,
      remoteTag,
      packageState,
      lockState,
      release
    })
  }
  return ok
}

function expectedFailureResidue(work, remote) {
  const tagCheck = spawnSync(
    'git',
    ['--git-dir', remote, 'show-ref', '--verify', '--quiet', `refs/tags/${TAG}`],
    { encoding: 'utf8' }
  )
  const worktree = spawnSync('git', ['-C', work, 'status', '--short'], { encoding: 'utf8' })
  return tagCheck.status !== 0 && (worktree.stdout ?? '').trim() === ''
}

function expectedSuccessResidue(work, remote) {
  const tagCheck = spawnSync(
    'git',
    ['--git-dir', remote, 'rev-parse', '--verify', `refs/tags/${TAG}^{}`],
    { encoding: 'utf8' }
  )
  const worktree = spawnSync('git', ['-C', work, 'status', '--short'], { encoding: 'utf8' })
  return tagCheck.status === 0 && (worktree.stdout ?? '').trim() === ''
}

function writeSupportScripts(support, bin, ghState) {
  writeFileSync(
    join(support, 'node-wrapper.sh'),
    `#!/bin/sh
if [ "\${1:-}" = "scripts/build-all.mjs" ] && [ "\${2:-}" = "--prepare-release" ]; then
  if [ "\${RELEASE_TEST_FAIL:-}" = "build" ]; then
    echo "fixture build failure" >&2
    exit 24
  fi
  exec "\${RELEASE_TEST_REAL_NODE}" "\${RELEASE_TEST_BUILD_STUB}"
fi
exec "\${RELEASE_TEST_REAL_NODE}" "$@"
`
  )
  writeFileSync(
    join(support, 'gh-wrapper.sh'),
    `#!/bin/sh
exec "\${RELEASE_TEST_REAL_NODE}" "\${RELEASE_TEST_GH_STUB}" "$@"
`
  )
  chmodSync(join(support, 'node-wrapper.sh'), 0o755)
  chmodSync(join(support, 'gh-wrapper.sh'), 0o755)
  cpSync(join(support, 'node-wrapper.sh'), join(bin, 'node'))
  cpSync(join(support, 'gh-wrapper.sh'), join(bin, 'gh'))

  writeFileSync(join(support, 'build-stub.mjs'), buildStub())
  writeFileSync(join(support, 'gh-stub.mjs'), ghStub())
  void ghState
}

function buildStub() {
  return `
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const yaml = require(${JSON.stringify(join(ROOT, 'node_modules/js-yaml'))})
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const assets = [
  \`OpenMail-\${version}-mac-arm64.dmg\`,
  \`OpenMail-\${version}-mac-arm64.zip\`,
  \`OpenMail-\${version}-mac-x64.dmg\`,
  \`OpenMail-\${version}-mac-x64.zip\`,
  \`OpenMail-\${version}-win-setup.exe\`
]
mkdirSync('release', { recursive: true })
for (const [index, name] of assets.entries()) {
  writeFileSync(\`release/\${name}\`, \`fixture asset \${index}\\n\`)
}
function manifest(path, names, primaryPath) {
  const files = names.map((url) => {
    const bytes = readFileSync(\`release/\${url}\`)
    return {
      url,
      sha512: createHash('sha512').update(bytes).digest('base64'),
      size: bytes.length
    }
  })
  writeFileSync(\`release/\${path}\`, yaml.dump({ version, files, path: primaryPath }))
}
manifest('latest-mac.yml', assets.slice(0, 4), \`OpenMail-\${version}-mac-arm64.zip\`)
manifest('latest.yml', assets.slice(4), \`OpenMail-\${version}-win-setup.exe\`)
`
}

function ghStub() {
  return `
import { readFileSync, writeFileSync } from 'node:fs'
const path = process.env.RELEASE_TEST_GH_STATE
const state = JSON.parse(readFileSync(path, 'utf8'))
const args = process.argv.slice(2)
const group = args[0]
const action = args[1]
const tag = args[2]
const failAt = process.env.RELEASE_TEST_FAIL
if (group !== 'release') {
  console.error(\`unknown fixture gh command: \${args.join(' ')}\`)
  process.exit(2)
}
if (action === 'view') {
  if (!state.release || state.release.tag !== tag) process.exit(1)
  if (args.includes('--json')) {
    for (const asset of state.release.assets.slice(0, failAt === 'assets' ? 6 : 7)) {
      console.log(asset)
    }
  } else {
    console.log(tag)
  }
  process.exit(0)
}
if (action === 'create') {
  if (state.release) process.exit(3)
  state.release = { tag, draft: true, assets: [] }
  writeFileSync(path, JSON.stringify(state))
  process.exit(0)
}
if (action === 'upload') {
  if (!state.release || state.release.tag !== tag) process.exit(4)
  if (failAt === 'upload') {
    console.error('fixture upload failure')
    process.exit(5)
  }
  state.release.assets = args
    .slice(3)
    .filter((asset) => asset !== '--clobber')
    .map((asset) => asset.split('/').pop())
  writeFileSync(path, JSON.stringify(state))
  process.exit(0)
}
if (action === 'edit') {
  if (!state.release || state.release.tag !== tag) process.exit(6)
  if (failAt === 'publish') {
    console.error('fixture publish failure')
    process.exit(7)
  }
  if (args.includes('--draft=false')) state.release.draft = false
  writeFileSync(path, JSON.stringify(state))
  process.exit(0)
}
if (action === 'delete') {
  if (state.release && state.release.tag === tag) state.release = null
  writeFileSync(path, JSON.stringify(state))
  process.exit(0)
}
console.error(\`unknown fixture gh action: \${action}\`)
process.exit(8)
`
}

function git(cwd, ...args) {
  const result = spawnSync('git', cwd ? ['-C', cwd, ...args] : args, {
    encoding: 'utf8'
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
  return result.stdout ?? ''
}

function dumpFailure(scenario, output, state) {
  console.error(`\\n${scenario.name} failed`)
  console.error(output)
  console.error(JSON.stringify(state, null, 2))
}
