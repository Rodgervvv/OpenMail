import { AI_API_PROTOCOLS, type AiApiConfig, type AiModel } from '../shared/settings'
import { parseExtraHeaders } from './ai-client'
import { withLocalNetworkUrlPermission } from './permission-gate'

/**
 * Listing models is a convenience, not a requirement: not every
 * OpenAI-compatible server implements `/models`, and the native protocols
 * shape it differently. We do a protocol-appropriate GET and ignore shapes we
 * don't recognize, so the user can always type the model ID by hand.
 */

function modelsEndpoint(
  config: AiApiConfig,
  apiKey: string | null
): {
  url: string
  headers: Record<string, string>
} {
  const base = config.baseUrl.trim().replace(/\/+$/, '')
  const extra = parseExtraHeaders(config.extraHeaders, apiKey ?? '')
  const authHeader: Record<string, string> =
    apiKey && config.authMode === 'bearer' ? { Authorization: `Bearer ${apiKey}` } : {}
  const xApiKey: Record<string, string> =
    apiKey && config.authMode === 'x-api-key' ? { 'x-api-key': apiKey } : {}
  switch (config.protocol) {
    case 'anthropic':
      // Anthropic's /models listing isn't a documented endpoint; listModels
      // for this protocol is invoked only from the UI as a nicety.
      return {
        url: `${base}/models`,
        headers: {
          ...(apiKey ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } : {}),
          ...extra
        }
      }
    case 'google':
      return {
        url: `${base}/models${apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`,
        headers: extra
      }
    default:
      return {
        url: `${base}/models`,
        headers: { ...authHeader, ...xApiKey, ...extra }
      }
  }
}

export async function listModels(config: AiApiConfig, apiKey: string | null): Promise<AiModel[]> {
  const { url, headers } = modelsEndpoint(config, apiKey)
  const res = await withLocalNetworkUrlPermission('aiTestNetwork', config.baseUrl, () =>
    fetch(url, { headers })
  )
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`${labelFor(config.protocol)} /models ${res.status}: ${body.slice(0, 200)}`)
  }
  const json = (await res.json()) as unknown
  return parseModelList(json)
}

function labelFor(protocol: AiApiConfig['protocol']): string {
  return AI_API_PROTOCOLS.find((p) => p.value === protocol)?.label ?? protocol
}

/**
 * Accept the three listing shapes we know about:
 *  - OpenAI:        `{ data: [{ id, ... }] }`
 *  - Gemini:        `{ models: [{ name, displayName, supportedGenerationMethods }] }`
 *  - Anthropic-ish: `{ data: [{ id, display_name, type }] }` (same as OpenAI)
 * Unknown shapes return `[]` — the UI falls back to free entry.
 */
function parseModelList(json: unknown): AiModel[] {
  if (!json || typeof json !== 'object') return []
  const asObject = json as { data?: unknown; models?: unknown }

  if (Array.isArray(asObject.data)) {
    return asObject.data
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return null
        const raw = entry as { id?: unknown; display_name?: unknown }
        if (typeof raw.id !== 'string' || !raw.id) return null
        return {
          id: raw.id,
          label:
            typeof raw.display_name === 'string' && raw.display_name ? raw.display_name : raw.id
        }
      })
      .filter((entry): entry is AiModel => entry !== null)
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  if (Array.isArray(asObject.models)) {
    return asObject.models
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return null
        const raw = entry as {
          name?: unknown
          displayName?: unknown
          supportedGenerationMethods?: unknown
        }
        if (typeof raw.name !== 'string' || !raw.name) return null
        // Skip embedding / vision-only models — they can't chat or emit JSON.
        const methods = Array.isArray(raw.supportedGenerationMethods)
          ? raw.supportedGenerationMethods
          : null
        if (methods && !methods.includes('generateContent')) return null
        const id = raw.name.replace(/^models\//, '')
        return {
          id,
          label:
            typeof raw.displayName === 'string' && raw.displayName
              ? `${raw.displayName} (${id})`
              : id
        }
      })
      .filter((entry): entry is AiModel => entry !== null)
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  return []
}
