import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import {
  createProfile,
  ELECTRON_STUB,
  PASS,
  readState,
  STORE_STUB,
  statePath,
  writeState
} from './check-device-sync-fixtures.mjs'

/**
 * Every round runs in a fresh Node process. Folder, WebDAV and libSQL use the
 * production transport modules; only Electron networking and the settings
 * stores are replaced at their package boundaries.
 */
export async function runExtendedDeviceSyncChecks({ root }) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'openmail-device-sync-processes-'))
  try {
    const workerPath = join(tempRoot, 'profile-worker.cjs')
    await buildWorker(root, workerPath)
    const verifier = createProfileVerifier(workerPath, tempRoot)

    const folderRoot = join(tempRoot, 'folder-remote')
    await verifier.runConvergence('folder', { kind: 'folder', root: folderRoot })

    const git = createGitFixtures(tempRoot)
    await verifier.runConvergence(
      'Git',
      { kind: 'git', repoPath: git.cloneA, remote: 'origin', branch: 'main' },
      { kind: 'git', repoPath: git.cloneB, remote: 'origin', branch: 'main' }
    )
    const dirtyNote = readFileSync(join(git.cloneA, 'local-note.txt'), 'utf8')
    const readme = readFileSync(join(git.cloneA, 'README.md'), 'utf8')
    if (dirtyNote !== 'keep this untracked\n' || readme !== 'seed\nlocal edit stays here\n') {
      throw new Error('Git transport modified the working tree or unrelated local files')
    }

    const webdav = await startWebDavServer()
    try {
      await verifier.runConvergence('WebDAV', {
        kind: 'webdav',
        url: webdav.url,
        username: webdav.username,
        password: webdav.password,
        directory: 'OpenMail',
        allowSelfSigned: false
      })
      await verifier.runExpectedFailure(
        'WebDAV authentication failure',
        {
          kind: 'webdav',
          url: webdav.url,
          username: webdav.username,
          password: 'wrong-password',
          directory: 'OpenMail',
          allowSelfSigned: false
        },
        '401'
      )
    } finally {
      await webdav.close()
    }

    await verifier.runExpectedFailure(
      'WebDAV connection failure',
      {
        kind: 'webdav',
        // Port 1 is reserved and not served by this fixture. A freshly
        // released ephemeral port can be taken by another process before
        // fetch gets a chance to fail.
        url: 'http://127.0.0.1:1/',
        username: 'unused',
        password: 'unused',
        directory: 'OpenMail',
        allowSelfSigned: false
      },
      'fetch failed'
    )

    const slow = await startStalledHttpServer()
    try {
      await verifier.runExpectedFailure(
        'WebDAV request timeout',
        {
          kind: 'webdav',
          url: slow.url,
          username: 'timeout',
          password: 'timeout',
          directory: 'OpenMail',
          allowSelfSigned: false
        },
        'timeout'
      )
    } finally {
      await slow.close()
    }

    const libsql = await startLibsqlPipelineServer()
    try {
      await verifier.runLibsqlCompatibility(libsql.url)
      await verifier.runExpectedFailure(
        'libSQL connection failure',
        {
          kind: 'libsql',
          databaseUrl: 'http://127.0.0.1:1',
          authToken: 'test-token'
        },
        'fetch failed'
      )
    } finally {
      await libsql.close()
    }

    console.log(
      'device sync: two isolated Node profiles converged through production Folder, Git, WebDAV, and libSQL transports; Git left working trees untouched; legacy libSQL import and local network failures/timeout passed'
    )
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function createGitFixtures(tempRoot) {
  const remote = join(tempRoot, 'git-remote.git')
  const seed = join(tempRoot, 'git-seed')
  const cloneA = join(tempRoot, 'git-clone-a')
  const cloneB = join(tempRoot, 'git-clone-b')
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })

  execFileSync('git', ['init', '--bare', remote], { stdio: 'pipe' })
  execFileSync('git', ['init', seed], { stdio: 'pipe' })
  git(seed, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(seed, 'config', 'user.name', 'OpenMail Test')
  git(seed, 'config', 'user.email', 'openmail-test@example.invalid')
  writeFileSync(join(seed, 'README.md'), 'seed\n')
  git(seed, 'add', 'README.md')
  git(seed, 'commit', '-m', 'seed repository')
  git(seed, 'remote', 'add', 'origin', remote)
  git(seed, 'push', '-u', 'origin', 'main')

  execFileSync('git', ['clone', remote, cloneA], { stdio: 'pipe' })
  execFileSync('git', ['clone', remote, cloneB], { stdio: 'pipe' })
  writeFileSync(join(cloneA, 'local-note.txt'), 'keep this untracked\n')
  writeFileSync(join(cloneA, 'README.md'), 'seed\nlocal edit stays here\n')
  return { cloneA, cloneB }
}

async function buildWorker(root, workerPath) {
  const result = await build({
    entryPoints: [join(root, 'scripts/check-device-sync-profile.mjs')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'openmail-device-sync-worker-stubs',
        setup(builder) {
          builder.onResolve({ filter: /^\.\.\/(messages-store|settings-store)$/ }, () => ({
            path: 'store',
            namespace: 'openmail-worker-store'
          }))
          builder.onResolve({ filter: /^electron$/ }, () => ({
            path: 'electron',
            namespace: 'openmail-worker-electron'
          }))
          builder.onLoad({ filter: /.*/, namespace: 'openmail-worker-store' }, () => ({
            contents: STORE_STUB,
            loader: 'js'
          }))
          builder.onLoad({ filter: /.*/, namespace: 'openmail-worker-electron' }, () => ({
            contents: ELECTRON_STUB,
            loader: 'js'
          }))
        }
      }
    ]
  })
  writeFileSync(workerPath, result.outputFiles[0].text)
}

function createProfileVerifier(workerPath, tempRoot) {
  let sequence = 0

  async function runProfile(stateFile, request, expectedFailure = null) {
    sequence += 1
    const requestPath = join(tempRoot, `request-${sequence}.json`)
    const resultPath = join(tempRoot, `result-${sequence}.json`)
    writeFileSync(requestPath, JSON.stringify(request))
    const processResult = await runWorker({
      workerPath,
      requestPath,
      stateFile,
      resultPath
    })
    let result
    try {
      result = JSON.parse(readFileSync(resultPath, 'utf8'))
    } catch {
      throw new Error(
        `isolated worker produced no result (status ${processResult.status}, signal ${
          processResult.signal
        }): ${trimOutput(processResult)}`
      )
    }
    if (expectedFailure) {
      if (processResult.status === 0 || result.ok) {
        throw new Error(`${expectedFailure}: expected the isolated worker to fail`)
      }
      return result
    }
    if (processResult.status !== 0 || !result.ok) {
      throw new Error(
        `isolated ${request.transport.kind} worker failed for ${stateFile} (status ${
          processResult.status
        }, signal ${processResult.signal}): ${result.error ?? trimOutput(processResult)}`
      )
    }
    return result
  }

  async function runConvergence(label, transport, secondTransport = transport) {
    const aPath = statePath(tempRoot, `${label}-a.json`)
    const bPath = statePath(tempRoot, `${label}-b.json`)
    writeState(aPath, createProfile('a', `${label} profile A`, 'Shared category A', 100))
    writeState(bPath, createProfile('b', `${label} profile B`, 'Shared category B', 200))

    const aFirst = await runProfile(aPath, profileRequest(transport, null, {}, true))
    assertPush(`A initial ${label} push`, aFirst.result, 5)

    const bFirst = await runProfile(bPath, profileRequest(secondTransport, null, {}))
    assertPush(`B initial ${label} merge`, bFirst.result, 5)
    assertCategory(bPath, 'Shared category B', `${label} profile B did not keep its newer category`)

    const aMerge = await runProfile(
      aPath,
      profileRequest(transport, aFirst.result.pushedHash, aFirst.result.remoteEtags)
    )
    if (aMerge.result.pulledRecords < 1) {
      throw new Error(`${label} profile A did not pull profile B's newer category`)
    }
    assertCategory(aPath, 'Shared category B', `${label} profile A did not converge`)

    const noOp = await runProfile(
      aPath,
      profileRequest(transport, aMerge.result.pushedHash, aMerge.result.remoteEtags)
    )
    if (noOp.result.pushedHash !== null || noOp.result.pushedRecords !== 0) {
      throw new Error(`${label} steady-state round unexpectedly uploaded a snapshot`)
    }

    const bState = readState(bPath)
    bState.settings.categories = []
    bState.meta.categoryDeletedAt.shared = 300
    writeState(bPath, bState)
    const bDelete = await runProfile(
      bPath,
      profileRequest(secondTransport, bFirst.result.pushedHash, bFirst.result.remoteEtags)
    )
    if (bDelete.result.pushedHash === null) {
      throw new Error(`${label} profile B did not push its deletion`)
    }

    await runProfile(
      aPath,
      profileRequest(transport, noOp.result.pushedHash, noOp.result.remoteEtags)
    )
    const finalA = readState(aPath)
    if (finalA.settings.categories.length !== 0) {
      throw new Error(`${label} deletion did not propagate to profile A`)
    }
    if (finalA.meta.categoryDeletedAt.shared !== 300) {
      throw new Error(`${label} deletion tombstone timestamp did not converge`)
    }
  }

  async function runLibsqlCompatibility(databaseUrl) {
    const aPath = statePath(tempRoot, 'libsql-a.json')
    const bPath = statePath(tempRoot, 'libsql-b.json')
    writeState(aPath, createProfile('a', 'libSQL profile A', 'Profile A local category', 100, true))
    writeState(bPath, createProfile('b', 'libSQL profile B', 'Profile B local category', 200, true))
    const transport = {
      kind: 'libsql',
      databaseUrl,
      authToken: 'test-token'
    }
    const a = await runProfile(aPath, profileRequest(transport, null, {}, true))
    if (a.result.pushedHash === null) throw new Error('libSQL profile A did not upload')
    const aState = readState(aPath)
    assertLibsqlImport(aState)

    const b = await runProfile(bPath, profileRequest(transport, null, {}, true))
    if (b.result.pulledRecords < 1 || b.result.pushedHash === null) {
      throw new Error(
        `libSQL profile B did not pull and merge imported records: ${JSON.stringify(b)}`
      )
    }
    assertLibsqlImport(readState(bPath))

    const aAgain = await runProfile(
      aPath,
      profileRequest(transport, a.result.pushedHash, a.result.remoteEtags)
    )
    if (aAgain.result.deviceCount < 3) {
      throw new Error('libSQL list did not expose the legacy fixture and the other profile')
    }
  }

  async function runExpectedFailure(label, transport, expectedText) {
    const path = statePath(tempRoot, `${label.replaceAll(' ', '-')}.json`)
    writeState(path, createProfile('failure', `${label} profile`, 'Failure category', 10, true))
    const result = await runProfile(path, profileRequest(transport, null, {}, true), label)
    if (!String(result.error).toLowerCase().includes(expectedText.toLowerCase())) {
      throw new Error(`${label}: unexpected error ${result.error}`)
    }
  }

  return { runConvergence, runLibsqlCompatibility, runExpectedFailure }
}

function runWorker({ workerPath, requestPath, stateFile, resultPath }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath], {
      env: {
        ...process.env,
        OPENMAIL_SYNC_REQUEST: requestPath,
        OPENMAIL_SYNC_STATE: stateFile,
        OPENMAIL_SYNC_RESULT: resultPath
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let timedOutMessage = ''
    let forceKillTimer
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    const timeout = setTimeout(() => {
      timedOut = true
      timedOutMessage = 'isolated worker exceeded its 26-second process timeout'
      child.kill('SIGTERM')
      forceKillTimer = setTimeout(() => child.kill('SIGKILL'), 1_000)
    }, 26_000)
    child.once('error', reject)
    child.once('close', (status, signal) => {
      clearTimeout(timeout)
      clearTimeout(forceKillTimer)
      if (timedOut) {
        reject(new Error(`${timedOutMessage}\n${stdout}\n${stderr}`.trim()))
        return
      }
      resolve({ status, signal, stdout, stderr })
    })
  })
}

function profileRequest(transport, lastPushedHash, remoteEtags, testTransport = false) {
  return {
    transport,
    passphrase: PASS,
    lastPushedHash,
    remoteEtags,
    testTransport
  }
}

function assertCategory(path, expected, message) {
  const state = readState(path)
  if (state.settings.categories[0]?.name !== expected) throw new Error(message)
}

function assertLibsqlImport(state) {
  if (
    !state.settings.categories.some(
      (candidate) => candidate.id === 'legacy-category' && candidate.name === 'Legacy category'
    )
  ) {
    throw new Error('legacy libSQL category fixture was not imported')
  }
  if (state.settings.categories.some((candidate) => candidate.id === 'legacy-deleted')) {
    throw new Error('legacy libSQL tombstone did not suppress its category')
  }
  if (state.settings.summaryLanguage !== 'zh') {
    throw new Error('legacy libSQL shared setting fixture was not imported')
  }
  if (state.settings.allowUncategorized !== false) {
    throw new Error('legacy libSQL boolean setting fixture was not imported')
  }
  if (state.settings.uncategorizedCountMode !== 'total') {
    throw new Error('legacy libSQL count-mode setting fixture was not imported')
  }
  if (Object.hasOwn(state.meta.kvUpdatedAt, 'ignoredByContract')) {
    throw new Error('legacy libSQL imported a non-shared settings key')
  }
  if (!state.overlays.some((overlay) => overlay.messageId === 'legacy@example.com')) {
    throw new Error('legacy libSQL overlay fixture was not imported')
  }
}

function assertPush(label, result, records) {
  if (result.pushedRecords !== records || result.pushedHash === null) {
    throw new Error(`${label}: unexpected result ${JSON.stringify(result)}`)
  }
}

function trimOutput(result) {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim().slice(0, 2_000)
}

async function startWebDavServer() {
  const username = 'openmail-test'
  const password = 'webdav-test-password'
  const expectedAuth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  const directories = new Set()
  const files = new Map()
  let etagSequence = 0

  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== expectedAuth) {
      response.writeHead(401, { 'content-type': 'text/plain' })
      response.end('authentication required')
      return
    }
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
    if (request.method === 'MKCOL') {
      const status = directories.has(pathname) ? 405 : 201
      directories.add(pathname)
      response.writeHead(status)
      response.end()
      return
    }
    if (request.method === 'PROPFIND') {
      if (!directories.has(pathname)) {
        response.writeHead(404)
        response.end()
        return
      }
      const blocks = []
      for (const [filePath, file] of files) {
        if (filePath.slice(0, filePath.lastIndexOf('/') + 1) !== pathname.replace(/\/?$/, '/')) {
          continue
        }
        blocks.push(
          `<d:response><d:href>${filePath}</d:href>` +
            `<d:propstat><d:prop><d:getetag>&quot;${file.etag}&quot;</d:getetag>` +
            `<d:getlastmodified>${new Date(file.modifiedAt).toUTCString()}</d:getlastmodified>` +
            '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
        )
      }
      response.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' })
      response.end(
        '<?xml version="1.0" encoding="utf-8"?>' +
          '<d:multistatus xmlns:d="DAV:">' +
          blocks.join('') +
          '</d:multistatus>'
      )
      return
    }
    if (request.method === 'PUT') {
      const body = await readRequestBody(request)
      etagSequence += 1
      files.set(pathname, {
        body,
        etag: `test-${etagSequence}`,
        modifiedAt: Date.now()
      })
      response.writeHead(201)
      response.end()
      return
    }
    if (request.method === 'GET') {
      const file = files.get(pathname)
      if (!file) {
        response.writeHead(404)
        response.end()
        return
      }
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        etag: `"${file.etag}"`
      })
      response.end(file.body)
      return
    }
    if (request.method === 'DELETE') {
      files.delete(pathname)
      response.writeHead(204)
      response.end()
      return
    }
    response.writeHead(405)
    response.end('unsupported WebDAV method')
  })
  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}/`,
    username,
    password,
    close: () => closeServer(server)
  }
}

async function startStalledHttpServer() {
  const sockets = new Set()
  const server = createServer(() => {
    // Intentionally never respond; the WebDAV request timeout must terminate it.
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}/`,
    async close() {
      for (const socket of sockets) socket.destroy()
      await closeServer(server)
    }
  }
}

async function startLibsqlPipelineServer() {
  const authToken = 'test-token'
  const kv = new Map([
    ['settings.summaryLanguage', { value_json: '"zh"', updated_at: 600 }],
    ['settings.uncategorizedAction', { value_json: '{"kind":"none"}', updated_at: 610 }],
    ['settings.allowUncategorized', { value_json: 'false', updated_at: 620 }],
    ['settings.uncategorizedCountMode', { value_json: '"total"', updated_at: 630 }],
    ['settings.ignoredByContract', { value_json: '"never-sync"', updated_at: 640 }]
  ])
  const categories = [
    {
      id: 'legacy-category',
      name: 'Legacy category',
      instructions: 'Imported from the old Turso schema',
      action_json: '{"kind":"none"}',
      icon: 'Archive',
      count_mode: 'total',
      position: 0,
      updated_at: 800,
      deleted_at: null
    },
    {
      id: 'legacy-deleted',
      name: 'Deleted category',
      instructions: '',
      action_json: '{"kind":"none"}',
      icon: 'Tag',
      count_mode: 'unread',
      position: 1,
      updated_at: 840,
      deleted_at: 900
    }
  ]
  const events = [
    {
      id: 1,
      type: 'overlay.set',
      payload_json: JSON.stringify({
        messageId: 'legacy@example.com',
        categoryId: 'legacy-category',
        aiSummary: 'Imported summary',
        aiPriority: 'high',
        aiNeedsReply: true,
        categorizedAt: 700
      }),
      created_at: 690
    }
  ]

  const server = createServer(async (request, response) => {
    if (
      request.method !== 'POST' ||
      request.url !== '/v2/pipeline' ||
      request.headers.authorization !== `Bearer ${authToken}`
    ) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    try {
      const payload = JSON.parse(await readRequestBody(request).then((body) => body.toString()))
      const results = []
      for (const entry of payload.requests ?? []) {
        if (entry.type === 'close') {
          results.push({ type: 'ok', response: { type: 'close' } })
          continue
        }
        const execute = executeFixtureSql(
          String(entry.stmt?.sql ?? ''),
          (entry.stmt?.args ?? []).map(decodeLibsqlValue),
          { events, categories, kv }
        )
        results.push({
          type: 'ok',
          response: { type: 'execute', result: execute }
        })
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ results }))
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({ error: error instanceof Error ? error.message : String(error) })
      )
    }
  })
  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => closeServer(server)
  }
}

function executeFixtureSql(sqlInput, args, fixture) {
  const sql = sqlInput.replace(/\s+/g, ' ').trim()
  if (sql.startsWith('CREATE TABLE')) return executeResult([], [], 0)
  if (sql === 'SELECT 1 AS one') {
    return executeResult(['one'], [[toLibsqlValue(1)]], 0)
  }
  if (
    sql === "SELECT payload_json, created_at FROM events WHERE type = 'overlay.set' ORDER BY id ASC"
  ) {
    return tableResult(
      ['payload_json', 'created_at'],
      fixture.events
        .filter((event) => event.type === 'overlay.set')
        .sort((a, b) => a.id - b.id)
        .map((event) => [event.payload_json, event.created_at])
    )
  }
  if (
    sql ===
    'SELECT id, name, instructions, action_json, icon, count_mode, position, updated_at, deleted_at FROM categories ORDER BY position ASC'
  ) {
    return tableResult(
      [
        'id',
        'name',
        'instructions',
        'action_json',
        'icon',
        'count_mode',
        'position',
        'updated_at',
        'deleted_at'
      ],
      [...fixture.categories]
        .sort((a, b) => a.position - b.position)
        .map((row) => [
          row.id,
          row.name,
          row.instructions,
          row.action_json,
          row.icon,
          row.count_mode,
          row.position,
          row.updated_at,
          row.deleted_at
        ])
    )
  }
  if (sql === 'SELECT key, value_json, updated_at FROM kv WHERE key LIKE ?') {
    const prefix = String(args[0] ?? '').replace(/%$/, '')
    return tableResult(
      ['key', 'value_json', 'updated_at'],
      [...fixture.kv.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key, value.value_json, value.updated_at])
    )
  }
  if (sql === 'SELECT key FROM kv WHERE key = ? LIMIT 1') {
    const key = String(args[0] ?? '')
    return tableResult(['key'], fixture.kv.has(key) ? [[key]] : [])
  }
  if (sql === 'SELECT key, updated_at FROM kv WHERE key LIKE ?') {
    const prefix = String(args[0] ?? '').replace(/%$/, '')
    return tableResult(
      ['key', 'updated_at'],
      [...fixture.kv.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key, value.updated_at])
    )
  }
  if (sql === 'SELECT value_json FROM kv WHERE key = ? LIMIT 1') {
    const key = String(args[0] ?? '')
    const value = fixture.kv.get(key)
    return tableResult(['value_json'], value ? [[value.value_json]] : [])
  }
  if (sql.startsWith('INSERT INTO kv (key, value_json, updated_at) VALUES (?, ?, ?)')) {
    const [key, value, updatedAt] = args
    fixture.kv.set(String(key), {
      value_json: String(value),
      updated_at: Number(updatedAt)
    })
    return executeResult([], [], 1)
  }
  throw new Error(`unsupported fixture SQL: ${sql}`)
}

function decodeLibsqlValue(value) {
  if (value?.type === 'integer') return Number(value.value)
  if (value?.type === 'float') return Number(value.value)
  if (value?.type === 'text') return String(value.value)
  if (value?.type === 'blob') return Buffer.from(value.base64, 'base64')
  return null
}

function toLibsqlValue(value) {
  if (value === null || value === undefined) return { type: 'null' }
  if (typeof value === 'number') return { type: 'integer', value: String(value) }
  return { type: 'text', value: String(value) }
}

function tableResult(names, rows) {
  return executeResult(
    names,
    rows.map((cells) => cells.map(toLibsqlValue)),
    0
  )
}

function executeResult(names, rows, affected) {
  return {
    cols: names.map((name) => ({ name })),
    rows,
    affected_row_count: affected
  }
}

async function readRequestBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks)
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

async function closeServer(server) {
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
}
