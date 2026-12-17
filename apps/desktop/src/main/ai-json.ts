import { generateText, type LanguageModel } from 'ai'
import type { z } from 'zod'

export class InvalidAiJsonResponseError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'InvalidAiJsonResponseError'
  }
}

/**
 * Ask for a JSON object as ordinary chat text. Some OpenAI-compatible
 * gateways reject `response_format`, while native providers wrap schema
 * failures in an opaque `AI_NoObjectGeneratedError`. Requesting the shape in
 * the prompt and validating locally works consistently across all protocols.
 */
export async function generateJsonObject<T>(input: {
  model: LanguageModel
  schema: z.ZodType<T>
  system: string
  prompt: string
  responseShape: string
  maxOutputTokens: number
  abortSignal?: AbortSignal
}): Promise<{
  object: T
  usage: { inputTokens?: number; outputTokens?: number }
}> {
  const generated = await generateText({
    model: input.model,
    system: `${input.system}

Return ONLY one valid JSON object. Do not wrap it in Markdown fences or add
any text before or after it. Use this shape:
${input.responseShape}`,
    prompt: `${input.prompt}

Respond with the JSON object only.`,
    maxOutputTokens: input.maxOutputTokens,
    abortSignal: input.abortSignal
  })
  const { objects, parseError } = extractJsonObjects(generated.text)
  if (objects.length === 0) {
    if (!generated.text.trim()) {
      throw new InvalidAiJsonResponseError('The AI endpoint returned an empty response.')
    }
    throw new InvalidAiJsonResponseError(
      'The AI endpoint returned a response that did not contain a valid JSON object.',
      parseError ? { cause: parseError } : undefined
    )
  }

  let firstValidationError: string | null = null
  for (const object of objects) {
    const parsed = input.schema.safeParse(object)
    if (parsed.success) return { object: parsed.data, usage: generated.usage }
    firstValidationError ??= parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || 'response'}: ${issue.message}`)
      .join('; ')
  }

  throw new InvalidAiJsonResponseError(
    `The AI endpoint returned JSON that did not match the expected fields (${firstValidationError ?? 'invalid shape'}).`
  )
}

/** Parse the JSON object from plain JSON, a Markdown fence, or surrounding prose. */
export function parseJsonObject(raw: string): Record<string, unknown> {
  const { objects, parseError } = extractJsonObjects(raw)
  if (objects.length > 0) return objects[0]
  if (!raw.trim()) {
    throw new InvalidAiJsonResponseError('The AI endpoint returned an empty response.')
  }
  throw new InvalidAiJsonResponseError(
    'The AI endpoint returned a response that did not contain a valid JSON object.',
    parseError ? { cause: parseError } : undefined
  )
}

function extractJsonObjects(raw: string): {
  objects: Record<string, unknown>[]
  parseError: unknown
} {
  const trimmed = raw.trim()
  if (!trimmed) return { objects: [], parseError: null }

  const fenced: string[] = []
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    fenced.push(match[1].trim())
  }

  const candidates = [trimmed, ...fenced, ...collectBalancedObjects(trimmed)]
  for (const block of fenced) candidates.push(...collectBalancedObjects(block))

  const objects: Record<string, unknown>[] = []
  let parseError: unknown
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate)
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        objects.push(value as Record<string, unknown>)
      }
    } catch (error) {
      parseError = error
    }
  }
  return { objects, parseError }
}

function collectBalancedObjects(text: string): string[] {
  const objects: string[] = []
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== '{') continue
    const object = balancedObjectAt(text, start)
    if (object) objects.push(object)
  }
  return objects
}

function balancedObjectAt(text: string, start: number): string | null {
  let depth = 0
  let inString = false
  let escaped = false

  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
    } else if (char === '{') {
      depth++
    } else if (char === '}') {
      depth--
      if (depth === 0) return text.slice(start, index + 1)
      if (depth < 0) return null
    }
  }
  return null
}
