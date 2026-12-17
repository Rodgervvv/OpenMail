import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

const CACHE_TTL_MS = 5 * 60 * 1000
const lookupCache = new Map<string, { expiresAt: number; local: boolean }>()

function normalizedHostname(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
}

function privateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number)
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false
  }
  const [first, second] = parts
  return (
    first === 10 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 224 && second <= 239) ||
    (first === 255 && second === 255)
  )
}

function privateIpv6(address: string): boolean {
  const normalized = address.toLowerCase().split('%')[0]
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized)
  if (mapped) return privateIpv4(mapped[1])
  const firstGroup = normalized.split(':')[0]
  if (!firstGroup) return false
  const first = Number.parseInt(firstGroup, 16)
  if (!Number.isFinite(first)) return false
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00
}

export function isLocalNetworkAddress(address: string): boolean {
  const normalized = normalizedHostname(address)
  const family = isIP(normalized)
  if (family === 4) return privateIpv4(normalized)
  if (family === 6) return privateIpv6(normalized)
  return false
}

export function isLoopbackHost(host: string): boolean {
  const normalized = normalizedHostname(host)
  return normalized === 'localhost' || normalized === '::1' || normalized.startsWith('127.')
}

/**
 * Names that commonly resolve through mDNS or an internal DNS zone are treated
 * as local before calling lookup(), because resolving some of them can itself
 * require local-network access on macOS.
 */
export function isReservedLocalHostname(host: string): boolean {
  const normalized = normalizedHostname(host)
  if (!normalized || isIP(normalized) || isLoopbackHost(normalized)) return false
  return (
    !normalized.includes('.') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.lan') ||
    normalized.endsWith('.internal') ||
    normalized.endsWith('.home.arpa')
  )
}

type DnsResolver = (host: string) => Promise<string[]>

async function defaultResolver(host: string): Promise<string[]> {
  const records = await lookup(host, { all: true, verbatim: false })
  return records.map((record) => record.address)
}

export async function hostNeedsLocalNetworkPermission(
  rawHost: string,
  resolveDns: DnsResolver = defaultResolver
): Promise<boolean> {
  const host = normalizedHostname(rawHost)
  if (!host || isLoopbackHost(host)) return false
  if (isIP(host)) return isLocalNetworkAddress(host)
  if (isReservedLocalHostname(host)) return true

  const cached = lookupCache.get(host)
  if (cached && cached.expiresAt > Date.now()) return cached.local
  let local = false
  try {
    const addresses = await resolveDns(host)
    local = addresses.some(isLocalNetworkAddress)
  } catch {
    local = false
  }
  lookupCache.set(host, { expiresAt: Date.now() + CACHE_TTL_MS, local })
  return local
}

export function hostNeedsLocalNetworkPermissionFromUrl(url: string): Promise<boolean> {
  try {
    return hostNeedsLocalNetworkPermission(new URL(url).hostname)
  } catch {
    return Promise.resolve(false)
  }
}

export function clearLocalNetworkLookupCache(): void {
  lookupCache.clear()
}
