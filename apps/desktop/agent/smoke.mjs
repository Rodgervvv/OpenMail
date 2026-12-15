#!/usr/bin/env node
/**
 * Exercises an isolated Electron startup through the local agent control
 * server, checks the SQLite schema, then shuts down only the process launched
 * by this run.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const port = await freePort()
const child = spawn(process.execPath, ['agent/server.mjs'], {
  cwd: root,
  env: { ...process.env, AGENT_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe']
})

let output = ''
child.stdout.on('data', (chunk) => {
  output += chunk
})
child.stderr.on('data', (chunk) => {
  output += chunk
})

const exited = new Promise((resolve) => {
  child.once('exit', (code, signal) => resolve({ code, signal }))
})

let session
let passed = false
try {
  const status = await waitForStatus(port, exited)
  session = status.session
  if (status.userData !== join(session, 'user-data')) {
    throw new Error(`unexpected isolated profile: ${status.userData}`)
  }
  if (!existsSync(join(status.userData, 'cache.sqlite')) || !existsSync(status.logs)) {
    throw new Error('startup did not create its database and diagnostic log')
  }

  const bridgeResult = await request(port, 'POST', '/eval', {
    script:
      'return window.api.settings.get().then((settings) => ({ ' +
      'bridge: Boolean(window.api?.settings?.get), ' +
      'pollIntervalMinutes: settings.pollIntervalMinutes }))'
  })
  if (!bridgeResult.result?.bridge || bridgeResult.result.pollIntervalMinutes !== 5) {
    throw new Error(`preload bridge check failed: ${JSON.stringify(bridgeResult)}`)
  }
  const tables = sqliteTables(join(status.userData, 'cache.sqlite'))
  if (!tables.includes('messages') || !tables.includes('account_sync_state')) {
    throw new Error(`core SQLite tables missing: ${tables.join(', ')}`)
  }
  await waitForRenderer(port)

  const quitResult = await request(port, 'POST', '/quit')
  if (!quitResult.bye) throw new Error(`unexpected quit response: ${JSON.stringify(quitResult)}`)
  const exit = await withTimeout(exited, 10_000, 'agent server did not stop after /quit')
  if (exit.code !== 0) {
    throw new Error(`smoke process exited with ${JSON.stringify(exit)}`)
  }
  if (statSync(join(status.userData, 'cache.sqlite')).size === 0) {
    throw new Error('cache.sqlite is empty')
  }
  passed = true
  console.log(
    `smoke: isolated startup, renderer, SQLite, preload, and shutdown passed (${status.userData})`
  )
} finally {
  if (session && passed) rmSync(session, { recursive: true, force: true })
  if (!passed) {
    child.kill('SIGTERM')
    console.error(output.trim())
    if (session) console.error(`smoke session retained at ${session}`)
  }
}

async function freePort() {
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', resolve)
  })
  const address = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return address.port
}

async function waitForStatus(port, processExit) {
  let processResult
  processExit.then((result) => {
    processResult = result
  })
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (processResult) throw new Error(`agent exited early: ${JSON.stringify(processResult)}`)
    try {
      return await request(port, 'GET', '/status')
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw new Error('agent did not become ready within 30 seconds')
}

async function waitForRenderer(port) {
  let lastResult
  for (let attempt = 0; attempt < 80; attempt += 1) {
    lastResult = await request(port, 'POST', '/eval', {
      script:
        'return { title: document.title, bodyTextLength: document.body?.innerText.length ?? 0, ' +
        'apiSettings: Boolean(window.api?.settings?.get) }'
    }).catch(() => null)
    if (
      lastResult?.result?.title &&
      lastResult.result.bodyTextLength >= 50 &&
      lastResult.result.apiSettings
    ) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`renderer readiness check failed: ${JSON.stringify(lastResult)}`)
}

async function request(port, method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || `request failed: ${response.status}`)
  return data
}

async function withTimeout(promise, milliseconds, message) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

function sqliteTables(path) {
  const result = spawnSync(
    'sqlite3',
    [path, 'select name from sqlite_master where type = "table"'],
    {
      encoding: 'utf8'
    }
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || 'sqlite3 schema check failed')
  return result.stdout.split('\n').filter(Boolean)
}
