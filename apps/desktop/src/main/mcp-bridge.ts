// Redirect accidental stdout writes to stderr so JSON-RPC framing on stdout is never corrupted.
// eslint-disable-next-line no-console
console.log = (...args: unknown[]) => console.error(...args)

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema
} from '@modelcontextprotocol/sdk/types.js'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function resolveEndpoint(): string {
  const explicit = (process.env.OPENMAIL_MCP_URL || '').trim()
  if (explicit) {
    const u = new URL(explicit)
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
      throw new Error('OPENMAIL_MCP_URL must point to loopback (127.0.0.1 or localhost)')
    }
    return u.toString()
  }
  const port = Number(process.env.OPENMAIL_MCP_PORT || '')
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      'Missing OPENMAIL_MCP_PORT (set it to the local port shown in OpenMail -> Settings -> MCP Service)'
    )
  }
  return `http://127.0.0.1:${port}/mcp`
}

async function main(): Promise<void> {
  const token = (process.env.OPENMAIL_MCP_TOKEN || '').trim()
  if (!token) {
    process.stderr.write(
      '[openmail-mcp-bridge] Missing OPENMAIL_MCP_TOKEN. Copy the stdio config from OpenMail -> Settings -> MCP Service.\n'
    )
    process.exit(1)
  }

  const endpoint = resolveEndpoint()
  let remote: Client | null = null
  let connecting: Promise<Client> | null = null

  const connectOnce = async (): Promise<Client> => {
    const client = new Client(
      { name: 'openmail-stdio-bridge', version: '1.0.0' },
      { capabilities: {} }
    )
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      reconnectionOptions: {
        maxReconnectionDelay: 5_000,
        initialReconnectionDelay: 500,
        reconnectionDelayGrowFactor: 1.5,
        maxRetries: 2
      }
    })
    await client.connect(transport)
    return client
  }

  const ensureRemote = async (forceReconnect = false): Promise<Client> => {
    if (forceReconnect && remote) {
      const old = remote
      remote = null
      await old.close().catch(() => {})
    }
    if (remote) return remote
    if (!connecting) {
      connecting = (async () => {
        let lastErr: unknown
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const client = await connectOnce()
            remote = client
            return client
          } catch (err) {
            lastErr = err
            await sleep(350 * (attempt + 1))
          }
        }
        const msg = lastErr instanceof Error ? lastErr.message : String(lastErr)
        throw new Error(
          `Cannot reach OpenMail MCP service at ${endpoint}. Open OpenMail and enable Settings -> MCP Service (keep the app running in background). Detail: ${msg}`
        )
      })().finally(() => {
        connecting = null
      })
    }
    return connecting
  }

  // Fail fast at startup if OpenMail is unreachable so users see a clear stderr message.
  await ensureRemote()

  const server = new Server(
    { name: 'openmail', version: '1.0.0' },
    { capabilities: { tools: {}, resources: {}, prompts: {} } }
  )

  const forward = async <T>(fn: (client: Client) => Promise<T>): Promise<T> => {
    let client = await ensureRemote()
    try {
      return await fn(client)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // Reconnect once if the local HTTP session was rotated/closed or OpenMail restarted.
      if (/session|404|ECONNREFUSED|fetch failed|socket|closed/i.test(message)) {
        client = await ensureRemote(true)
        return fn(client)
      }
      throw err
    }
  }

  server.setRequestHandler(ListToolsRequestSchema, (req) =>
    forward((client) => client.listTools(req.params))
  )
  server.setRequestHandler(CallToolRequestSchema, (req, extra) =>
    forward((client) =>
      client.callTool(req.params, undefined, {
        signal: extra.signal,
        ...(extra._meta && typeof extra._meta === 'object' ? { _meta: extra._meta } : {})
      })
    )
  )
  server.setRequestHandler(ListResourcesRequestSchema, (req) =>
    forward((client) => client.listResources(req.params))
  )
  server.setRequestHandler(ListResourceTemplatesRequestSchema, (req) =>
    forward((client) => client.listResourceTemplates(req.params))
  )
  server.setRequestHandler(ReadResourceRequestSchema, (req, extra) =>
    forward((client) => client.readResource(req.params, { signal: extra.signal }))
  )
  server.setRequestHandler(ListPromptsRequestSchema, (req) =>
    forward((client) => client.listPrompts(req.params))
  )
  server.setRequestHandler(GetPromptRequestSchema, (req) =>
    forward((client) => client.getPrompt(req.params))
  )

  const cleanup = async () => {
    await server.close().catch(() => {})
    await remote?.close().catch(() => {})
    process.exit(0)
  }
  process.on('SIGINT', () => void cleanup())
  process.on('SIGTERM', () => void cleanup())

  const stdio = new StdioServerTransport()
  await server.connect(stdio)
}

main().catch((err) => {
  process.stderr.write(
    `[openmail-mcp-bridge] ${err instanceof Error ? err.message : String(err)}\n`
  )
  process.exit(1)
})
