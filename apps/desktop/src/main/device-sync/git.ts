import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { i18nError } from '../../shared/i18n'
import { DEVICE_SYNC_DIRECTORY } from '../../shared/settings'
import { type DeviceSyncTransport, MAX_SNAPSHOT_BYTES, type RemoteDeviceFile } from './types'

const DEFAULT_REMOTE = 'origin'
const MAX_GIT_OUTPUT = 2 * 1024 * 1024
const MAX_GIT_ATTEMPTS = 3

type GitResult = {
  code: number
  stdout: Buffer
  stderr: Buffer
}

type GitRuntime = {
  root: string
  remote: string
  branch: string
}

function trimOutput(buffer: Buffer): string {
  return buffer.toString('utf8').trim()
}

function runGit(
  cwd: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv
    input?: Buffer
    allowFailure?: boolean
    maxBytes?: number
  } = {}
): Promise<GitResult> {
  return new Promise((resolvePromise, reject) => {
    const maxBytes = options.maxBytes ?? MAX_GIT_OUTPUT
    const child = spawn('git', ['-C', cwd, ...args], {
      cwd,
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let oversized = false

    function collect(chunks: Buffer[], chunk: Buffer, stream: 'stdout' | 'stderr'): void {
      if (stream === 'stdout') {
        stdoutBytes += chunk.length
        if (stdoutBytes > maxBytes) {
          oversized = true
          child.kill()
          return
        }
      } else {
        stderrBytes += chunk.length
        if (stderrBytes > maxBytes) {
          oversized = true
          child.kill()
          return
        }
      }
      chunks.push(chunk)
    }

    child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk, 'stdout'))
    child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk, 'stderr'))
    child.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(i18nError('errors.deviceSync.gitUnavailable'))
        return
      }
      reject(error)
    })
    child.on('close', (code) => {
      if (oversized) {
        reject(new Error('Git output exceeded the safety limit.'))
        return
      }
      const result: GitResult = {
        code: code ?? 1,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr)
      }
      if (result.code !== 0 && !options.allowFailure) {
        const message = trimOutput(result.stderr) || trimOutput(result.stdout)
        reject(new Error(message || `Git exited with status ${result.code}.`))
        return
      }
      resolvePromise(result)
    })
    if (options.input) child.stdin.end(options.input)
    else child.stdin.end()
  })
}

function validateRemoteName(value: string): string {
  const remote = value.trim() || DEFAULT_REMOTE
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) {
    throw new Error('Invalid Git remote name.')
  }
  return remote
}

function validateBranchName(value: string): string {
  const branch = value.trim()
  if (!branch || branch.startsWith('-') || branch.startsWith('@{') || /\s/.test(branch)) {
    throw new Error(branch ? 'Invalid Git branch name.' : 'Git branch name is required.')
  }
  return branch
}

function snapshotPath(deviceId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(deviceId)) throw new Error('Invalid device id.')
  return `${DEVICE_SYNC_DIRECTORY}/devices/${deviceId}.omsync`
}

async function inspectRuntime(
  repoPath: string,
  remoteInput: string,
  branchInput: string
): Promise<GitRuntime> {
  const requestedPath = resolve(repoPath.trim())
  if (!repoPath.trim()) throw new Error('Choose a Git repository folder.')

  const gitDir = await runGit(requestedPath, ['rev-parse', '--absolute-git-dir'], {
    allowFailure: true
  })
  if (gitDir.code !== 0) throw i18nError('errors.deviceSync.gitNotRepository')

  const topLevel = await runGit(requestedPath, ['rev-parse', '--show-toplevel'], {
    allowFailure: true
  })
  const root = topLevel.code === 0 ? trimOutput(topLevel.stdout) : trimOutput(gitDir.stdout)
  const remote = validateRemoteName(remoteInput)
  const remoteUrl = await runGit(root, ['remote', 'get-url', remote], { allowFailure: true })
  if (remoteUrl.code !== 0) {
    throw i18nError('errors.deviceSync.gitNoRemote', { remote })
  }

  let branch = branchInput.trim()
  if (!branch) {
    const current = await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      allowFailure: true
    })
    if (current.code !== 0) {
      throw i18nError('errors.deviceSync.gitNotOnBranch')
    }
    branch = trimOutput(current.stdout)
  }
  branch = validateBranchName(branch)
  const validBranch = await runGit(root, ['check-ref-format', '--branch', branch], {
    allowFailure: true
  })
  if (validBranch.code !== 0) throw i18nError('errors.deviceSync.gitInvalidBranch')

  return { root, remote, branch }
}

async function identityEnv(root: string): Promise<NodeJS.ProcessEnv> {
  const [name, email] = await Promise.all([
    runGit(root, ['config', '--get', 'user.name'], { allowFailure: true }),
    runGit(root, ['config', '--get', 'user.email'], { allowFailure: true })
  ])
  const resolvedName = name.code === 0 ? trimOutput(name.stdout) : ''
  const resolvedEmail = email.code === 0 ? trimOutput(email.stdout) : ''
  return {
    GIT_AUTHOR_NAME: resolvedName || 'OpenMail Sync',
    GIT_AUTHOR_EMAIL: resolvedEmail || 'openmail-sync@localhost',
    GIT_COMMITTER_NAME: resolvedName || 'OpenMail Sync',
    GIT_COMMITTER_EMAIL: resolvedEmail || 'openmail-sync@localhost'
  }
}

async function remoteHead(runtime: GitRuntime): Promise<string | null> {
  const listed = await runGit(runtime.root, [
    'ls-remote',
    '--heads',
    runtime.remote,
    `refs/heads/${runtime.branch}`
  ])
  const line = trimOutput(listed.stdout).split('\n')[0] ?? ''
  if (!line) return null
  const [sha, ref] = line.split('\t')
  if (ref !== `refs/heads/${runtime.branch}` || !/^[0-9a-f]{40,64}$/.test(sha)) {
    throw new Error('The Git remote returned an unexpected branch reference.')
  }
  await runGit(runtime.root, ['fetch', '--no-tags', runtime.remote, `refs/heads/${runtime.branch}`])
  const commit = await runGit(runtime.root, ['rev-parse', 'FETCH_HEAD^{commit}'])
  return trimOutput(commit.stdout)
}

function parseTreeEntries(output: Buffer): { path: string; etag: string }[] {
  const entries: { path: string; etag: string }[] = []
  for (const rawEntry of output.toString('utf8').split('\0')) {
    if (!rawEntry) continue
    const tab = rawEntry.indexOf('\t')
    if (tab < 0) continue
    const [mode, type, object] = rawEntry.slice(0, tab).split(' ')
    const path = rawEntry.slice(tab + 1)
    if (mode === '100644' && type === 'blob' && /^[0-9a-f]{40,64}$/.test(object)) {
      entries.push({ path, etag: object })
    }
  }
  return entries
}

/**
 * Git transport backed by a repository the user already cloned. Snapshots
 * are committed directly to the configured remote branch with Git plumbing,
 * so the user's working tree, index and local branch are never modified.
 * Authentication is delegated to the system Git credential helper or SSH
 * agent; OpenMail stores no repository token.
 */
export function createGitTransport(config: {
  repoPath: string
  remote?: string
  branch: string
}): DeviceSyncTransport {
  let runtimePromise: Promise<GitRuntime> | null = null
  let lastHead: string | null = null
  let listedFiles = new Map<string, RemoteDeviceFile>()

  function runtime(): Promise<GitRuntime> {
    runtimePromise ??= inspectRuntime(
      config.repoPath,
      config.remote ?? DEFAULT_REMOTE,
      config.branch
    )
    return runtimePromise
  }

  const transport: DeviceSyncTransport = {
    kind: 'git',
    async test() {
      const current = await runtime()
      await remoteHead(current)
    },
    async list() {
      const current = await runtime()
      const head = await remoteHead(current)
      lastHead = head
      listedFiles = new Map()
      if (!head) return []

      const tree = await runGit(current.root, [
        'ls-tree',
        '-r',
        '-z',
        head,
        '--',
        `${DEVICE_SYNC_DIRECTORY}/devices`
      ])
      const timestamp = await runGit(current.root, ['show', '-s', '--format=%ct', head])
      const commitMs = Number(trimOutput(timestamp.stdout)) * 1000
      const modifiedAt = Number.isFinite(commitMs) && commitMs > 0 ? commitMs : 0
      const prefix = `${DEVICE_SYNC_DIRECTORY}/devices/`
      const files: RemoteDeviceFile[] = []
      for (const entry of parseTreeEntries(tree.stdout)) {
        if (!entry.path.startsWith(prefix) || !entry.path.endsWith('.omsync')) continue
        const name = entry.path.slice(prefix.length, -'.omsync'.length)
        if (!name || name.includes('/')) continue
        const file = { deviceId: name, etag: entry.etag, modifiedAt }
        files.push(file)
        listedFiles.set(name, file)
      }
      return files
    },
    async download(deviceId) {
      const current = await runtime()
      const path = snapshotPath(deviceId)
      let object = listedFiles.get(deviceId)?.etag
      if (!object) {
        const head = lastHead ?? (await remoteHead(current))
        if (!head) throw new Error('The Git repository has no sync snapshots yet.')
        const entry = await runGit(current.root, ['rev-parse', `${head}:${path}`], {
          allowFailure: true
        })
        if (entry.code !== 0) throw new Error('The requested sync snapshot is missing.')
        object = trimOutput(entry.stdout)
      }
      const blob = await runGit(current.root, ['cat-file', 'blob', object], {
        maxBytes: MAX_SNAPSHOT_BYTES + 1
      })
      if (blob.stdout.length > MAX_SNAPSHOT_BYTES) {
        throw new Error('Sync snapshot is unexpectedly large.')
      }
      return blob.stdout
    },
    async upload(deviceId, data) {
      if (data.length > MAX_SNAPSHOT_BYTES) {
        throw new Error('Sync snapshot is unexpectedly large.')
      }
      const current = await runtime()
      const path = snapshotPath(deviceId)
      const identity = await identityEnv(current.root)

      for (let attempt = 1; attempt <= MAX_GIT_ATTEMPTS; attempt += 1) {
        const base = await remoteHead(current)
        const work = await mkdtemp(join(tmpdir(), 'openmail-git-sync-'))
        try {
          const dataFile = join(work, 'snapshot.omsync')
          const indexFile = join(work, 'index')
          await writeFile(dataFile, data)
          const env = { ...identity, GIT_INDEX_FILE: indexFile }
          if (base) await runGit(current.root, ['read-tree', base], { env })
          else await runGit(current.root, ['read-tree', '--empty'], { env })

          const blob = await runGit(current.root, ['hash-object', '-w', '--no-filters', dataFile], {
            env
          })
          await runGit(
            current.root,
            ['update-index', '--add', '--cacheinfo', `100644,${trimOutput(blob.stdout)},${path}`],
            { env }
          )
          const tree = await runGit(current.root, ['write-tree'], { env })
          const commitArgs = [
            'commit-tree',
            trimOutput(tree.stdout),
            ...(base ? ['-p', base] : []),
            '-m',
            `OpenMail sync snapshot: ${deviceId}`
          ]
          const commit = await runGit(current.root, commitArgs, { env })
          const pushed = await runGit(
            current.root,
            ['push', current.remote, `${trimOutput(commit.stdout)}:refs/heads/${current.branch}`],
            { allowFailure: true }
          )
          if (pushed.code === 0) {
            lastHead = trimOutput(commit.stdout)
            listedFiles.set(deviceId, {
              deviceId,
              etag: trimOutput(blob.stdout),
              modifiedAt: Date.now()
            })
            return
          }
          const message = trimOutput(pushed.stderr) || trimOutput(pushed.stdout)
          const retryable = /non-fast-forward|fetch first|failed to push|rejected|stale info/i.test(
            message
          )
          if (!retryable || attempt === MAX_GIT_ATTEMPTS) {
            throw new Error(message || `Git push failed with status ${pushed.code}.`)
          }
        } finally {
          await rm(work, { recursive: true, force: true })
        }
      }
    }
  }

  return transport
}
