import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { generateText, type LanguageModel } from 'ai'
import { i18nError } from '../shared/i18n'
import type { PermissionCopyKey } from '../shared/permissions'
import {
  AI_API_CONFIG_DEFAULT,
  type AiApiConfig,
  type AiApiProtocol,
  aiConfigRequiresKey
} from '../shared/settings'
import { isPermissionDeniedError, withLocalNetworkUrlPermission } from './permission-gate'
import { assertAiEnabled, getAiApiConfig, getApiKey, recordAiUsage } from './settings-store'

/**
 * Authentication quirks per protocol. `authMode` is meaningful only for
 * OpenAI-compatible endpoints:
 *
 *  - `bearer`      → `Authorization: Bearer <key>` (OpenAI, DeepSeek,
 *                    OpenRouter, Groq, Ollama, LM Studio, most gateways)
 *  - `x-api-key`   → `Authorization: Bearer` is abandoned; the key travels in
 *                    the header the endpoint expects (Anthropic-style proxies)
 *  - `none`        → no auth at all (local servers that reject dummy keys)
 *
 * Native protocols ignore `authMode`: the AI SDK providers place the key
 * correctly (`x-api-key` for Anthropic, `x-goog-api-key` for Gemini).
 */

/** Resolve a config against the shipped defaults (protocol first). */
function withDefaults(config: AiApiConfig): AiApiConfig {
  if (config.protocol !== AI_API_CONFIG_DEFAULT.protocol) return config
  return {
    ...config,
    baseUrl: config.baseUrl.trim() || AI_API_CONFIG_DEFAULT.baseUrl,
    authMode: config.authMode || AI_API_CONFIG_DEFAULT.authMode
  }
}

/** Trim a trailing slash so `${base}/chat/completions` stays well-formed. */
function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

/**
 * Parse `Key: Value` lines from the user's extra-headers field. Invalid lines
 * are skipped rather than failing the whole request — headers here are an
 * advanced escape hatch, not the main path. `${apiKey}` is substituted so
 * gateways that want a second auth header can reuse the key.
 */
export function parseExtraHeaders(raw: string, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const sep = trimmed.indexOf(':')
    if (sep <= 0) continue
    const name = trimmed.slice(0, sep).trim()
    const value = trimmed.slice(sep + 1).trim()
    if (!name || !value) continue
    headers[name] = value.replace(/\$\{apiKey\}/g, apiKey)
  }
  return headers
}

export type ResolvedAiClient = {
  model: LanguageModel
  /** Human label used in error messages, e.g. "OpenAI-compatible". */
  label: string
}

/**
 * Build the AI SDK language model for a resolved config + key.
 *
 * Every protocol gets a user-overridable base URL: proxies, gateways and
 * local servers are first-class, not an afterthought.
 */
export function buildAiModel(
  config: AiApiConfig,
  apiKey: string | null,
  protocolLabel: string
): ResolvedAiClient {
  const resolved = withDefaults(config)
  const baseURL = normalizeBaseUrl(resolved.baseUrl)
  const key = apiKey ?? ''
  const extraHeaders = parseExtraHeaders(resolved.extraHeaders, key)

  switch (resolved.protocol) {
    case 'anthropic':
      return {
        label: protocolLabel,
        model: createAnthropic({
          apiKey: key,
          baseURL,
          headers: extraHeaders
        })(resolved.model)
      }
    case 'google':
      return {
        label: protocolLabel,
        model: createGoogleGenerativeAI({
          apiKey: key,
          baseURL,
          headers: extraHeaders
        })(resolved.model)
      }
    case 'openai-compatible':
      return {
        label: protocolLabel,
        model: createOpenAICompatible({
          name: 'openmail',
          baseURL,
          // `apiKey` only ever adds the Bearer header, so pass it only in
          // `bearer` mode: keyless local servers must not see a stray
          // Authorization header, and `x-api-key` endpoints get the key
          // through the header below instead.
          ...(resolved.authMode === 'bearer' && key ? { apiKey: key } : {}),
          headers:
            resolved.authMode === 'x-api-key' && key
              ? { ...extraHeaders, 'x-api-key': key }
              : extraHeaders
        })(resolved.model)
      }
  }
}

/**
 * Load the saved config + key for the background AI features. Throws a
 * localized error when the user hasn't finished setting things up, so
 * callers don't have to repeat that check.
 */
export async function getConfiguredAiClient(
  copy: PermissionCopyKey = 'aiUse'
): Promise<ResolvedAiClient> {
  await assertAiEnabled()
  const config = await getAiApiConfig()
  if (!config?.model) throw i18nError('errors.ai.notConfigured')
  const apiKey = await getApiKey(copy)
  // Keyless is only valid for OpenAI-compatible local servers.
  if (!apiKey && aiConfigRequiresKey(config)) throw i18nError('errors.ai.noApiKey')
  await withLocalNetworkUrlPermission('aiUseNetwork', config.baseUrl, () => undefined)
  return buildAiModel(config, apiKey, protocolLabel(config.protocol))
}

function protocolLabel(protocol: AiApiProtocol): string {
  switch (protocol) {
    case 'anthropic':
      return 'Anthropic'
    case 'google':
      return 'Google Gemini'
    default:
      return 'OpenAI-compatible'
  }
}

/**
 * Probe the endpoint with a real one-shot chat call. This is the strongest
 * possible "does it work" check: it exercises DNS, URL shape, auth, model ID
 * and the response parser in one round-trip, without spending more than a
 * handful of tokens. Network failures return a result; a permission denial is
 * thrown so the UI can keep the pre-notice flow visible.
 */
export async function testAiApi(
  config: AiApiConfig,
  apiKey: string | null
): Promise<{ ok: boolean; status: number; error: string | null; latencyMs: number }> {
  const started = Date.now()
  try {
    const client = buildAiModel(config, apiKey, protocolLabel(config.protocol))
    const { usage } = await withLocalNetworkUrlPermission('aiTestNetwork', config.baseUrl, () =>
      generateText({
        model: client.model,
        prompt: 'Reply with OK.',
        maxOutputTokens: 160
      })
    )
    recordAiUsage('test', usage).catch(() => {})
    return { ok: true, status: 200, error: null, latencyMs: Date.now() - started }
  } catch (err) {
    if (isPermissionDeniedError(err)) throw err
    const status = extractHttpStatus(err)
    const error = extractErrorMessage(err)
    return { ok: false, status, error, latencyMs: Date.now() - started }
  }
}

/**
 * AI SDK errors carry the HTTP status on `err.statusCode` (APICallError) and
 * sometimes in `err.response.status` (GatewayInternalServerError). Network
 * failures have neither; 0 tells the UI "didn't reach the server".
 */
function extractHttpStatus(err: unknown): number {
  const candidate = err as { statusCode?: unknown; status?: unknown }
  if (typeof candidate.statusCode === 'number') return candidate.statusCode
  if (typeof candidate.status === 'number') return candidate.status
  return 0
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    // APICallError appends the provider's body after the URL; the vendor
    // prose ("invalid api key", "model not found") is the useful part.
    return err.message
  }
  return String(err)
}
