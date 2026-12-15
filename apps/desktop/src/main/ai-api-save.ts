import { i18nError } from '../shared/i18n'
import {
  type AiApiCredentials,
  type AiApiTestResult,
  aiConfigRequiresKey
} from '../shared/settings'

/**
 * Save an AI endpoint only after a successful live probe. Keeping the
 * credential fallback and no-key check here makes the IPC contract testable
 * without registering the full Electron handler table.
 */
export async function saveAiApiAfterProbe(
  credentials: AiApiCredentials,
  dependencies: {
    getStoredApiKey: () => Promise<string | null>
    probe: (config: AiApiCredentials, apiKey: string | null) => Promise<AiApiTestResult>
    save: (credentials: AiApiCredentials) => Promise<unknown>
  }
): Promise<unknown> {
  const key = credentials.clearKey
    ? null
    : credentials.apiKey
      ? credentials.apiKey
      : await dependencies.getStoredApiKey()
  if (!key && aiConfigRequiresKey(credentials)) throw i18nError('errors.ai.noApiKey')
  const probe = await dependencies.probe(credentials, key)
  if (!probe.ok) {
    throw i18nError('errors.ai.testFailed', {
      status: probe.status,
      message: probe.error ?? ''
    })
  }
  return dependencies.save(credentials)
}
