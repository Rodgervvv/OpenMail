import { generateText, type LanguageModel } from 'ai'
import { z } from 'zod'
import type {
  AiDigestResult,
  AiRewriteMode,
  AiRewriteResult,
  AiThreadSummary,
  SummaryLanguage
} from '../shared/settings'
import { SUMMARY_LANGUAGES } from '../shared/settings'
import { generateJsonObject } from './ai-json'
import { recordAiUsage } from './settings-store'

/**
 * On-demand AI reading helpers: bucket digests, conversation summaries and
 * composer rewrite. All three are user-triggered (never background), share the
 * same prompt language rules as categorization, and record usage.
 */

const SUMMARY_LANGUAGE_NAMES = SUMMARY_LANGUAGES.filter((l) => l.value !== 'auto')

function languageDirective(summaryLanguage: SummaryLanguage, sourceHint: string): string {
  const forced = SUMMARY_LANGUAGE_NAMES.find((l) => l.value === summaryLanguage)?.promptName
  if (forced) return `Write every bullet in ${forced}, regardless of the source language.`
  return `Write every bullet in the dominant language of the ${sourceHint}.`
}

/** Small JSON-schema generator, mirroring ai-categorize's style. */
function bulletSchema(maxPoints: number) {
  return z.object({ points: z.array(z.string()).min(1).max(maxPoints) })
}

// ---------------------------------------------------------------------------
// Bucket digest — "catch up on this view"
// ---------------------------------------------------------------------------

export type DigestInput = {
  /** Human name of the bucket ("Inbox", "Invoices", …) for the prompt. */
  bucketLabel: string
  /** Previews of the messages being covered, newest first. */
  previews: {
    subject: string | null
    from: string
    date: number
    preview: string
    seen: boolean
  }[]
  summaryLanguage: SummaryLanguage
  model: LanguageModel
}

const digestSchema = bulletSchema(5)

/**
 * Produce a 2–4 bullet catch-up of a list bucket. Input is the lightweight
 * previews (subject / sender / one-line summary) — no full bodies, which keeps
 * the call cheap and bounded regardless of mailbox size.
 */
export async function digestBucket(input: DigestInput): Promise<AiDigestResult> {
  const { previews } = input
  const lines = previews
    .map((p) => {
      const when = new Date(p.date).toISOString().slice(0, 10)
      return `- [${when}] ${p.from}: ${p.subject ?? '(no subject)'} — ${p.preview || '(no preview)'}`
    })
    .join('\n')

  const system = `You summarize an email list so the user can catch up in seconds.
Output 2 to 4 bullets, each ONE short sentence (under 140 chars), no line
breaks inside a bullet, no markdown symbols other than a leading "- ".
${languageDirective(input.summaryLanguage, 'emails')}
Merge related items; call out anything urgent, any deadline, any money/tax/
security matter, and anything explicitly awaiting the user's answer. Skip
greetings, signatures and marketing fluff. Never invent facts.`

  const prompt = `Mailbox view: ${input.bucketLabel}
Messages (newest first, ${previews.length} total):
${lines}`

  const { object, usage } = await generateJsonObject({
    model: input.model,
    schema: digestSchema,
    system,
    prompt,
    responseShape: '{"points":["one short bullet","another short bullet"]}',
    maxOutputTokens: 500
  })
  recordAiUsage('digest', usage).catch(() => {})
  return {
    points: normalizeBullets(object.points, 4),
    covered: previews.length,
    generatedAt: Date.now()
  }
}

/** Trim bullets to a sane count and collapse stray line breaks. */
function normalizeBullets(points: string[], max: number): string[] {
  return points
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0)
    .slice(0, max)
    .map((p) => p.replace(/^[-•*]\s*/, ''))
}

// ---------------------------------------------------------------------------
// Conversation summary — "summarize this thread"
// ---------------------------------------------------------------------------

export type ThreadSummaryInput = {
  threadKey: string
  subject: string | null
  messages: {
    from: string
    date: number
    body: string
  }[]
  summaryLanguage: SummaryLanguage
  model: LanguageModel
}

const threadSchema = bulletSchema(5)

export async function summarizeThread(input: ThreadSummaryInput): Promise<AiThreadSummary> {
  const lines = input.messages
    .map((m) => {
      const when = new Date(m.date).toISOString().slice(0, 16).replace('T', ' ')
      return `--- ${when} — ${m.from} ---\n${truncate(m.body, 2200)}`
    })
    .join('\n\n')

  const system = `You summarize an email conversation. Output 2 to 4 bullets:
what the conversation is about, where it stands, and what (if anything) is
still open or waiting on the user. Each bullet is ONE short sentence (under
160 chars), no markdown other than a leading "- ".
${languageDirective(input.summaryLanguage, 'conversation')}
Never invent facts, dates, names or commitments.`

  const prompt = `Conversation: ${input.subject ?? '(no subject)'} (${input.messages.length} messages)

${lines}`

  const { object, usage } = await generateJsonObject({
    model: input.model,
    schema: threadSchema,
    system,
    prompt,
    responseShape: '{"points":["one short bullet","another short bullet"]}',
    maxOutputTokens: 600
  })
  recordAiUsage('thread', usage).catch(() => {})
  return {
    points: normalizeBullets(object.points, 4),
    messageCount: input.messages.length,
    subject: input.subject,
    generatedAt: Date.now()
  }
}

// ---------------------------------------------------------------------------
// Composer rewrite / proofread
// ---------------------------------------------------------------------------

const REWRITE_PROMPTS: Record<AiRewriteMode, string> = {
  proofread:
    'Fix spelling, grammar and punctuation. Do not rephrase, restructure, change tone or add/remove meaning. Output only the corrected text.',
  rewrite:
    'Rewrite this so it reads more clearly and naturally while keeping the same meaning, tone and language. Output only the rewritten text.',
  shorter:
    'Tighten this text: keep every essential fact and the tone, remove redundancy. Aim for roughly 70% of the original length. Output only the shortened text.',
  formal:
    'Rewrite this in a more formal, professional register while keeping the same meaning and language. Output only the rewritten text.'
}

export async function rewriteText(input: {
  mode: AiRewriteMode
  text: string
  context?: string
  model: LanguageModel
}): Promise<AiRewriteResult> {
  const system = `You edit email text on behalf of the user. ${REWRITE_PROMPTS[input.mode]}
Preserve the original language. No explanations, no quotes, no markdown fences.
If the text is already clean, return it unchanged.`

  const contextBlock = input.context?.trim()
    ? `\nContext (the rest of the draft, for tone only — DO NOT output it):\n"""\n${truncate(input.context, 2000)}\n"""\n`
    : ''

  const prompt = `Text to edit:${contextBlock}
"""
${truncate(input.text, 4000)}
"""`

  const { text, usage } = await generateText({
    model: input.model,
    system,
    prompt,
    maxOutputTokens: 1200
  })
  recordAiUsage('rewrite', usage).catch(() => {})
  return { text: stripFences(text).trim() }
}

function stripFences(text: string): string {
  const fenced = text.match(/^```[a-z]*\n([\s\S]*?)\n```$/i)
  return fenced ? fenced[1] : text
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}\n…[truncated]`
}
