import { randomUUID } from 'node:crypto'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'
import { createMcpServerForClient, type McpServerDeps } from './mcp-server'
import {
  authenticateToken,
  clientStatus,
  getClientRow,
  getServiceState,
  touchClient
} from './mcp-store'

const MAX_BODY_BYTES = 2 * 1024 * 1024

type SessionEntry = {
  transport: StreamableHTTPServerTransport
  clientId: string
  server: ReturnType<typeof createMcpServerForClient>
}

let httpServer: http.Server | null = null
let listeningPort: number | null = null
const sessions = new Map<string, SessionEntry>()
let depsRef: McpServerDeps | null = null
let onActivity: (() => void) | null = null

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  if (res.writableEnded || res.headersSent) return
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders
  })
  res.end(text)
}

function jsonRpcHttpError(code: number, message: string) {
  return { jsonrpc: '2.0', error: { code, message }, id: null }
}

function isLoopbackHostHeader(host: string | undefined, port: number): boolean {
  if (!host) return false
  const normalized = host.trim().toLowerCase()
  return (
    normalized === `127.0.0.1:${port}` ||
    normalized === `localhost:${port}` ||
    (port === 80 && (normalized === '127.0.0.1' || normalized === 'localhost'))
  )
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true
  const value = origin.trim().toLowerCase()
  if (value === 'null' || value === 'file://' || value === 'app://.') return true
  try {
    const parsed = new URL(value)
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    )
  } catch {
    return false
  }
}

function bearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1].trim() : null
}

function isRequestAuthorizedForClient(clientId: string): {
  ok: boolean
  reason?: string
  status?: number
} {
  const service = getServiceState()
  if (!service.enabled)
    return { ok: false, reason: 'OpenMail MCP service is disabled', status: 503 }
  const row = getClientRow(clientId)
  if (!row) return { ok: false, reason: 'Client grant no longer exists', status: 401 }
  const status = clientStatus(row)
  if (status === 'revoked' || status === 'expired') {
    return { ok: false, reason: `Client grant is ${status}`, status: 401 }
  }
  return { ok: true }
}

function isJsonRequestAuthorized(req: IncomingMessage, res: ServerResponse, port: number): boolean {
  const rawUrl = req.url || '/'
  const pathname = rawUrl.split('?')[0]
  if (pathname !== '/mcp') {
    sendJson(res, 404, { error: 'Not found' })
    return false
  }
  if (!isLoopbackHostHeader(req.headers.host, port)) {
    sendJson(res, 403, { error: 'Forbidden Host header' })
    return false
  }
  if (!isAllowedOrigin(req.headers.origin)) {
    sendJson(res, 403, { error: 'Forbidden Origin header' })
    return false
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { allow: 'GET, POST, DELETE, OPTIONS' })
    res.end()
    return false
  }
  return true
}

async function readBody(
  req: IncomingMessage
): Promise<{ body?: unknown; error?: { status: number; message: string } }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let total = 0
    let finished = false
    const fail = (status: number, message: string) => {
      if (finished) return
      finished = true
      resolve({ error: { status, message } })
    }
    req.on('data', (chunk: Buffer) => {
      if (finished) return
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        fail(413, 'Request body exceeds 2 MiB limit')
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (finished) return
      finished = true
      if (chunks.length === 0) {
        resolve({ body: undefined })
        return
      }
      try {
        resolve({ body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      } catch {
        resolve({ error: { status: 400, message: 'Invalid JSON body' } })
      }
    })
    req.on('error', () => fail(400, 'Request stream error'))
  })
}

async function handleMcpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const port = listeningPort
  if (!port) {
    sendJson(res, 503, { error: 'MCP server is not listening' })
    return
  }
  if (!isJsonRequestAuthorized(req, res, port)) return

  const token = bearerToken(req)
  const auth = token ? authenticateToken(token) : null
  if (!auth) {
    sendJson(
      res,
      401,
      jsonRpcHttpError(-32001, 'Unauthorized: provide a valid OpenMail MCP Bearer token'),
      {
        'www-authenticate': 'Bearer realm="openmail-mcp"'
      }
    )
    return
  }

  touchClient(auth.id)
  const stateCheck = isRequestAuthorizedForClient(auth.id)
  if (!stateCheck.ok && stateCheck.status === 401) {
    void disconnectMcpSessionsForClient(auth.id)
    sendJson(
      res,
      401,
      jsonRpcHttpError(-32001, stateCheck.reason || 'Client grant is no longer active')
    )
    return
  }

  const sessionIdHeader = req.headers['mcp-session-id']
  const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader
  const method = (req.method || 'GET').toUpperCase()

  let parsedBody: unknown
  if (method === 'POST') {
    const parsed = await readBody(req)
    if (parsed.error) {
      sendJson(res, parsed.error.status, jsonRpcHttpError(-32700, parsed.error.message))
      return
    }
    parsedBody = parsed.body
  }

  // Re-check client state after body read to close race windows.
  const afterRead = isRequestAuthorizedForClient(auth.id)
  if (!afterRead.ok && afterRead.status === 401) {
    await disconnectMcpSessionsForClient(auth.id)
    sendJson(res, 401, jsonRpcHttpError(-32001, afterRead.reason || 'Client grant revoked'))
    return
  }
  const service = getServiceState()
  if (sessionId) {
    const existing = sessions.get(sessionId)
    if (!existing) {
      sendJson(
        res,
        404,
        jsonRpcHttpError(-32004, 'MCP session not found or expired; re-initialize')
      )
      return
    }
    if (existing.clientId !== auth.id) {
      sendJson(
        res,
        403,
        jsonRpcHttpError(-32003, 'MCP session belongs to a different client grant')
      )
      return
    }
    const stillAllowed = isRequestAuthorizedForClient(existing.clientId)
    if (!stillAllowed.ok && !service.paused) {
      await disconnectMcpSessionsForClient(existing.clientId)
      sendJson(res, 401, jsonRpcHttpError(-32001, stillAllowed.reason || 'Grant inactive'))
      return
    }
    await existing.transport.handleRequest(req, res, parsedBody)
    return
  }

  if (method !== 'POST' || !isInitializeRequest(parsedBody)) {
    sendJson(
      res,
      400,
      jsonRpcHttpError(-32000, 'Bad Request: initialize a session first (missing mcp-session-id)')
    )
    return
  }

  if (!depsRef) {
    sendJson(res, 503, jsonRpcHttpError(-32000, 'MCP runtime not initialized'))
    return
  }

  const currentDeps = depsRef
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    enableJsonResponse: true,
    keepAliveMs: 20_000
  })
  const mcpServer = createMcpServerForClient(auth.id, currentDeps)
  transport.onclose = () => {
    if (transport.sessionId) {
      sessions.delete(transport.sessionId)
    }
    void mcpServer.close().catch(() => {})
    onActivity?.()
  }

  try {
    await mcpServer.connect(transport)
    await transport.handleRequest(req, res, parsedBody)
    if (transport.sessionId && !sessions.has(transport.sessionId)) {
      sessions.set(transport.sessionId, { transport, clientId: auth.id, server: mcpServer })
    }
    onActivity?.()
  } catch (error) {
    if (transport.sessionId) sessions.delete(transport.sessionId)
    await mcpServer.close().catch(() => {})
    if (!res.headersSent) {
      sendJson(
        res,
        500,
        jsonRpcHttpError(
          -32603,
          error instanceof Error ? error.message.slice(0, 200) : 'Internal MCP server error'
        )
      )
    }
  }
}

export function setMcpHttpServerHooks(hooks: {
  deps: McpServerDeps
  onActivity?: () => void
}): void {
  depsRef = hooks.deps
  onActivity = hooks.onActivity ?? null
}

export async function startMcpHttpServer(
  preferredPort?: number
): Promise<{ endpoint: string; port: number }> {
  if (httpServer && listeningPort) {
    return { endpoint: `http://127.0.0.1:${listeningPort}/mcp`, port: listeningPort }
  }
  if (!depsRef) throw new Error('MCP server dependencies are not configured')

  const portsToTry =
    preferredPort && preferredPort > 0 && preferredPort <= 65535 ? [preferredPort, 0] : [0]
  let lastError: unknown = null

  for (const candidate of portsToTry) {
    try {
      const server = http.createServer((req, res) => {
        const pathname = (req.url || '/').split('?')[0]
        if (pathname === '/healthz' && req.method === 'GET') {
          sendJson(res, 200, {
            ok: true,
            service: 'openmail-mcp',
            state: getServiceState().paused ? 'paused' : 'running'
          })
          return
        }
        void handleMcpRequest(req, res).catch((error) => {
          if (!res.headersSent) {
            sendJson(res, 500, {
              error: error instanceof Error ? error.message.slice(0, 200) : 'Internal error'
            })
          }
        })
      })
      server.requestTimeout = 0
      server.headersTimeout = 30_000
      server.keepAliveTimeout = 30_000

      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off('listening', onListening)
          reject(err)
        }
        const onListening = () => {
          server.off('error', onError)
          resolve()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(candidate, '127.0.0.1')
      })

      const addr = server.address() as AddressInfo | string | null
      if (!addr || typeof addr === 'string' || addr.address !== '127.0.0.1') {
        await new Promise<void>((resolve) => server.close(() => resolve()))
        throw new Error(
          `Refusing non-loopback bind address: ${addr && typeof addr === 'object' ? addr.address : String(addr)}`
        )
      }

      httpServer = server
      listeningPort = addr.port
      return { endpoint: `http://127.0.0.1:${listeningPort}/mcp`, port: listeningPort }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Failed to start OpenMail MCP HTTP server')
}

export async function stopMcpHttpServer(): Promise<void> {
  await disconnectMcpSessionsForClient()
  const server = httpServer
  httpServer = null
  listeningPort = null
  if (!server) return
  await new Promise<void>((resolve) => {
    try {
      server.closeAllConnections?.()
    } catch {
      // ignore
    }
    server.close(() => resolve())
  })
}

export function getMcpHttpInfo(): {
  endpoint: string | null
  port: number | null
  activeSessions: number
} {
  return {
    endpoint: listeningPort ? `http://127.0.0.1:${listeningPort}/mcp` : null,
    port: listeningPort,
    activeSessions: sessions.size
  }
}

export function getActiveMcpClientIds(): string[] {
  return [...new Set([...sessions.values()].map((s) => s.clientId))]
}

export async function disconnectMcpSessionsForClient(clientId?: string): Promise<void> {
  const targets = [...sessions.entries()].filter(
    ([, entry]) => !clientId || entry.clientId === clientId
  )
  for (const [sid, entry] of targets) {
    sessions.delete(sid)
    try {
      await entry.transport.close()
    } catch {
      // best-effort close
    }
    try {
      await entry.server.close()
    } catch {
      // best-effort close
    }
  }
  if (targets.length > 0) onActivity?.()
}
