import { randomUUID } from 'node:crypto'
import { net, session } from 'electron'
import { type DeviceSyncTransport, MAX_SNAPSHOT_BYTES, type RemoteDeviceFile } from './types'

type WebDavCredentials = {
  url: string
  username: string
  password: string
  directory: string
  allowSelfSigned: boolean
}

/** Host currently trusted for self-signed certificates (one active setup). */
let trustedHost: string | null = null

/**
 * WebDAV servers on a NAS commonly use a self-signed certificate. Electron's
 * network stack is shared, so the exception is scoped to that exact hostname;
 * every other host keeps Chromium's normal verification.
 */
function applyCertificatePolicy(hostname: string | null): void {
  if (hostname === trustedHost) return
  trustedHost = hostname
  try {
    if (!hostname) {
      session.defaultSession.setCertificateVerifyProc(null)
      return
    }
    session.defaultSession.setCertificateVerifyProc((request, callback) => {
      callback(request.hostname === hostname ? 0 : -2)
    })
  } catch (err) {
    console.error('[device-sync] could not configure certificate policy:', err)
  }
}

function withSlash(value: string): string {
  return value.endsWith('/') ? value : `${value}/`
}

function childUrl(base: string, ...segments: string[]): string {
  const path = segments.map((segment) => encodeURIComponent(segment)).join('/')
  return new URL(path, base).toString()
}

function httpError(operation: string, status: number, body: string): Error {
  const detail = body
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
  const hints: Record<number, string> = {
    401: 'authentication failed — check the account and app password',
    403: 'permission denied — check that WebDAV is enabled for this account',
    404: 'folder not found',
    405: 'operation not allowed on this server',
    409: 'the parent folder does not exist',
    507: 'the storage is full'
  }
  const hint = hints[status] ?? 'unexpected server response'
  return new Error(`WebDAV ${operation} failed (${status}): ${hint}${detail ? ` — ${detail}` : ''}`)
}

export function createWebDavTransport(creds: WebDavCredentials): DeviceSyncTransport {
  const baseUrl = withSlash(creds.url.trim())
  applyCertificatePolicy(creds.allowSelfSigned ? new URL(baseUrl).hostname : null)

  const directorySegments = creds.directory
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
  const directoryUrl = withSlash(
    childUrl(baseUrl, ...(directorySegments.length > 0 ? directorySegments : ['OpenMail']))
  )
  const devicesUrl = withSlash(new URL('devices', directoryUrl).toString())
  const authHeader = `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}`

  async function request(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers as HeadersInit | undefined)
    headers.set('Authorization', authHeader)
    return net.fetch(url, {
      ...init,
      headers,
      signal: AbortSignal.timeout(20_000)
    })
  }

  async function mkcol(url: string): Promise<void> {
    const response = await request(url, { method: 'MKCOL' })
    // 201 = created, 405 = already exists.
    if (response.status === 201 || response.status === 405 || response.ok) return
    throw httpError('MKCOL', response.status, await response.text().catch(() => ''))
  }

  async function ensureDirectories(): Promise<void> {
    await mkcol(directoryUrl)
    await mkcol(devicesUrl)
  }

  async function list(): Promise<RemoteDeviceFile[]> {
    await ensureDirectories()
    const body =
      '<?xml version="1.0" encoding="utf-8"?>' +
      '<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:getlastmodified/></d:prop></d:propfind>'
    const response = await request(devicesUrl, {
      method: 'PROPFIND',
      headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body
    })
    if (!response.ok) {
      throw httpError('PROPFIND', response.status, await response.text().catch(() => ''))
    }
    return parsePropfind(await response.text())
  }

  const transport: DeviceSyncTransport = {
    kind: 'webdav',
    async test() {
      await ensureDirectories()
      const probeUrl = childUrl(devicesUrl, `.probe-${randomUUID()}.tmp`)
      try {
        const put = await request(probeUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'text/plain' },
          body: 'ok'
        })
        if (!put.ok) {
          throw httpError('PUT probe', put.status, await put.text().catch(() => ''))
        }
      } finally {
        await request(probeUrl, { method: 'DELETE' }).catch(() => {})
      }
      await list()
    },
    list,
    async download(deviceId) {
      const response = await request(childUrl(devicesUrl, `${deviceId}.omsync`))
      if (!response.ok) {
        throw httpError('GET', response.status, await response.text().catch(() => ''))
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.length > MAX_SNAPSHOT_BYTES) {
        throw new Error('Sync snapshot is unexpectedly large.')
      }
      return bytes
    },
    async upload(deviceId, data) {
      const response = await request(childUrl(devicesUrl, `${deviceId}.omsync`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(data)
      })
      if (!response.ok) {
        throw httpError('PUT', response.status, await response.text().catch(() => ''))
      }
    }
  }

  return transport
}

function parsePropfind(xml: string): RemoteDeviceFile[] {
  const files: RemoteDeviceFile[] = []
  const blocks = xml.match(/<(?:\w+:)?response\b[\s\S]*?<\/(?:\w+:)?response>/gi) ?? []
  for (const block of blocks) {
    const href = block.match(/<(?:\w+:)?href[^>]*>([^<]+)<\/(?:\w+:)?href>/i)?.[1]
    if (!href) continue
    let path: string
    try {
      path = decodeURIComponent(href.split('?')[0])
    } catch {
      continue
    }
    const name = path.replace(/\/+$/, '').split('/').pop() ?? ''
    if (!name.endsWith('.omsync')) continue
    const etag = block
      .match(/<(?:\w+:)?getetag[^>]*>([^<]*)<\/(?:\w+:)?getetag>/i)?.[1]
      ?.replace(/&quot;/g, '"')
      .trim()
    const modified = block.match(
      /<(?:\w+:)?getlastmodified[^>]*>([^<]*)<\/(?:\w+:)?getlastmodified>/i
    )?.[1]
    const modifiedAt = modified ? Date.parse(modified.trim()) || 0 : 0
    files.push({
      deviceId: name.slice(0, -'.omsync'.length),
      etag: etag || `${modifiedAt}`,
      modifiedAt
    })
  }
  return files
}
