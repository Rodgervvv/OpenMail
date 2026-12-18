import type {
  Account,
  AiRewriteMode,
  EmailAddress,
  EmailDraft,
  MessageWithBody
} from '@shared/settings'
import { isAiUsable } from '@shared/settings'
import {
  BoldIcon,
  BriefcaseIcon,
  ItalicIcon,
  Link2Icon,
  ListIcon,
  ListOrderedIcon,
  Loader2Icon,
  PenLineIcon,
  SendIcon,
  ShrinkIcon,
  SparklesIcon,
  UnderlineIcon,
  WandSparklesIcon,
  XIcon
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { AddressInput } from '@/components/address-input'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { type TFunction, useI18n } from '@/lib/i18n'
import { notify } from '@/lib/notifications'
import { cn } from '@/lib/utils'

export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: ComposeMode
  /** The message being replied-to / forwarded. Required except in `new` mode. */
  source?: MessageWithBody | null
  /** Accounts the user can send from. */
  accounts: Account[]
  /** Default account id — usually the one that received the source message. */
  defaultAccountId?: string
  /** Open the AI prompt row on mount (focus the "Draft with AI" input). */
  initialAiPromptOpen?: boolean
}

// ---------------------------------------------------------------------------
// Address parsing
// ---------------------------------------------------------------------------

/**
 * Parse a free-form "Name <addr@example>, other@example" input into
 * EmailAddress entries. Silently drops malformed chunks — the user can see
 * what got parsed by reading the chip list back. Tolerant on purpose.
 */
function parseAddresses(raw: string): EmailAddress[] {
  if (!raw.trim()) return []
  const parts = raw.split(/[,;\n]+/)
  const out: EmailAddress[] = []
  for (const part of parts) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const match = trimmed.match(/^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/)
    if (match) {
      const name = match[1]?.trim() || null
      const address = match[2].trim()
      if (address.includes('@')) out.push({ name, address })
      continue
    }
    if (trimmed.includes('@')) out.push({ name: null, address: trimmed })
  }
  return out
}

function formatAddresses(list: EmailAddress[]): string {
  return list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ')
}

// ---------------------------------------------------------------------------
// Reply-body builders
// ---------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function attributionLine(t: TFunction, source: MessageWithBody): string {
  const when = new Date(source.date).toLocaleString()
  const who = source.from
    ? source.from.name
      ? `${source.from.name} <${source.from.address}>`
      : source.from.address
    : t('inbox.unknownSender')
  return t('compose.attribution', { date: when, who })
}

function buildQuotedHtml(t: TFunction, source: MessageWithBody): string {
  const attr = escapeHtml(attributionLine(t, source))
  const body = source.bodyHtml
    ? source.bodyHtml
    : source.bodyText
      ? `<pre style="font-family:inherit;white-space:pre-wrap;margin:0">${escapeHtml(source.bodyText)}</pre>`
      : ''
  return (
    `<br><br><div class="gmail_quote" data-openmail-quote="reply">` +
    `<div dir="ltr" class="gmail_attr">${attr}</div>` +
    `<blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${body}</blockquote>` +
    `</div>`
  )
}

/** Text content of `editor` up to (but not including) the quote node. */
function extractTextBeforeQuote(editor: HTMLElement, quote: HTMLElement): string {
  const range = document.createRange()
  range.setStart(editor, 0)
  range.setEndBefore(quote)
  return range.toString().trim()
}

function prefixSubject(subject: string | null, prefix: 'Re' | 'Fwd'): string {
  const s = subject?.trim() || ''
  const re = prefix === 'Re' ? /^re:\s*/i : /^fwd?:\s*/i
  if (re.test(s)) return s
  return s ? `${prefix}: ${s}` : `${prefix}:`
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ComposeDialog({
  open,
  onOpenChange,
  mode,
  source,
  accounts,
  defaultAccountId,
  initialAiPromptOpen = false
}: Props): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const editorRef = useRef<HTMLDivElement | null>(null)
  const sendingRef = useRef(false)
  const editEpoch = useRef(0)
  const aiPending = useRef(false)
  const [accountId, setAccountId] = useState<string>(defaultAccountId ?? accounts[0]?.id ?? '')
  const [toInput, setToInput] = useState('')
  const [ccInput, setCcInput] = useState('')
  const [showCc, setShowCc] = useState(false)
  const [subject, setSubject] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [aiPromptOpen, setAiPromptOpen] = useState(false)
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiGenerating, setAiGenerating] = useState(false)
  const [rewriting, setRewriting] = useState(false)
  const [draftFeatureOn, setDraftFeatureOn] = useState(false)
  const [rewriteFeatureOn, setRewriteFeatureOn] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)
  const [lateSuggestion, setLateSuggestion] = useState<string | null>(null)

  useEffect(() => {
    editEpoch.current += 1
    aiPending.current = false
    if (!open) return
    let cancelled = false
    window.api.settings.get().then((s) => {
      if (cancelled) return
      const usable = isAiUsable(s)
      const canDraft = usable && s.aiFeatures.draftReplies
      setDraftFeatureOn(canDraft)
      setRewriteFeatureOn(usable && s.aiFeatures.rewrite)
      if (canDraft && initialAiPromptOpen) setAiPromptOpen(true)
      else setAiPromptOpen(false)
    })
    return () => {
      cancelled = true
    }
  }, [open, initialAiPromptOpen])

  const account = useMemo(() => accounts.find((a) => a.id === accountId), [accounts, accountId])

  // Reset + pre-fill whenever the dialog opens for a given source/mode.
  // Radix portal mounts the editor div asynchronously, so fall back to a
  // requestAnimationFrame loop until the ref is attached before writing to it.
  useEffect(() => {
    if (!open) return
    setError(null)
    setSending(false)
    setAccountId(defaultAccountId ?? accounts[0]?.id ?? '')
    setAiPromptOpen(false)
    setAiPrompt('')
    setAiGenerating(false)
    setRewriting(false)
    setAiError(null)
    setLateSuggestion(null)

    let cancelled = false
    function withEditor(write: (el: HTMLDivElement) => void): void {
      function tick(): void {
        if (cancelled) return
        const el = editorRef.current
        if (!el) {
          requestAnimationFrame(tick)
          return
        }
        write(el)
      }
      tick()
    }

    if (mode === 'new' || !source) {
      setToInput('')
      setCcInput('')
      setShowCc(false)
      setSubject('')
      withEditor((el) => {
        el.innerHTML = ''
      })
      return () => {
        cancelled = true
      }
    }

    const ownEmail = (
      defaultAccountId
        ? accounts.find((a) => a.id === defaultAccountId)?.email
        : source.accountId
          ? accounts.find((a) => a.id === source.accountId)?.email
          : undefined
    )?.toLowerCase()

    if (mode === 'forward') {
      setToInput('')
      setCcInput('')
      setShowCc(false)
      setSubject(prefixSubject(source.subject, 'Fwd'))
      withEditor((el) => {
        el.innerHTML =
          `<br><br><div data-openmail-quote="forward">` +
          `<div>${escapeHtml(t('compose.forwardedMessage'))}</div>` +
          `<div>${escapeHtml(t('compose.forwardFrom'))}: ${escapeHtml(
            source.from
              ? source.from.name
                ? `${source.from.name} <${source.from.address}>`
                : source.from.address
              : ''
          )}</div>` +
          `<div>${escapeHtml(t('compose.forwardDate'))}: ${escapeHtml(new Date(source.date).toLocaleString())}</div>` +
          `<div>${escapeHtml(t('compose.forwardSubject'))}: ${escapeHtml(source.subject ?? '')}</div><br>` +
          (source.bodyHtml ??
            (source.bodyText
              ? `<pre style="font-family:inherit;white-space:pre-wrap;margin:0">${escapeHtml(source.bodyText)}</pre>`
              : '')) +
          `</div>`
      })
      return () => {
        cancelled = true
      }
    }

    // reply / replyAll
    const to: EmailAddress[] = source.from ? [source.from] : []
    const cc: EmailAddress[] = []
    if (mode === 'replyAll') {
      for (const addr of [...source.to, ...source.cc]) {
        const a = addr.address.toLowerCase()
        if (a === ownEmail) continue
        if (to.some((t) => t.address.toLowerCase() === a)) continue
        if (cc.some((t) => t.address.toLowerCase() === a)) continue
        cc.push(addr)
      }
    }
    setToInput(formatAddresses(to))
    setCcInput(formatAddresses(cc))
    setShowCc(cc.length > 0)
    setSubject(prefixSubject(source.subject, 'Re'))
    withEditor((el) => {
      el.innerHTML = buildQuotedHtml(t, source)
      // Caret at the very top so the user can start typing above the quote.
      const range = document.createRange()
      range.setStart(el, 0)
      range.collapse(true)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    })
    return () => {
      cancelled = true
    }
  }, [open, mode, source, accounts, defaultAccountId, t])

  // Focus the first empty relevant field when the dialog opens.
  useEffect(() => {
    if (!open) return
    const id = setTimeout(() => {
      if (aiPromptOpen) {
        const el = document.getElementById('compose-ai-prompt') as HTMLInputElement | null
        el?.focus()
        return
      }
      if (mode === 'new' || mode === 'forward') {
        const el = document.getElementById('compose-to') as HTMLInputElement | null
        el?.focus()
      } else {
        editorRef.current?.focus()
      }
    }, 50)
    return () => clearTimeout(id)
  }, [open, mode, aiPromptOpen])

  function exec(command: string, value?: string): void {
    editorRef.current?.focus()
    document.execCommand(command, false, value)
  }

  function insertLink(): void {
    const url = window.prompt(t('compose.linkUrlPrompt'), 'https://')
    if (!url) return
    exec('createLink', url)
  }

  // --- AI proofread / rewrite of the current selection ----------------------
  // Capture the selection range up front: focusing the toolbar or awaiting
  // the model would lose it. On success the replacement is inserted over the
  // same range.
  function captureSelection(): { text: string; range: Range } | null {
    const el = editorRef.current
    const sel = window.getSelection()
    if (!el || !sel || sel.rangeCount === 0 || sel.isCollapsed) return null
    const range = sel.getRangeAt(0)
    if (!el.contains(range.commonAncestorContainer)) return null
    const text = range.toString()
    if (!text.trim()) return null
    return { text, range: range.cloneRange() }
  }

  async function handleRewrite(mode: AiRewriteMode): Promise<void> {
    if (!rewriteFeatureOn || aiPending.current || sendingRef.current) return
    const el = editorRef.current
    if (!el) return
    const selection = captureSelection()
    if (!selection) {
      notify.attention(t('compose.selectTextFirst'))
      return
    }
    const epoch = editEpoch.current
    const snapshot = el.innerHTML
    aiPending.current = true
    setRewriting(true)
    setAiError(null)
    setLateSuggestion(null)
    try {
      // Everything the user wrote is context for tone; the selection-wrapped
      // part is what actually gets replaced.
      const quoteEl = el.querySelector(':scope > [data-openmail-quote]') as HTMLElement | null
      const context = quoteEl ? extractTextBeforeQuote(el, quoteEl) : el.innerText.trim()
      const result = await window.api.ai.rewrite({
        mode,
        text: selection.text,
        context: context === selection.text ? undefined : context
      })
      if (epoch !== editEpoch.current || editorRef.current !== el || !el.isConnected) return
      if (!result.text.trim()) return
      if (el.innerHTML !== snapshot || sendingRef.current) {
        setLateSuggestion(result.text)
        return
      }
      const range = selection.range
      range.deleteContents()
      // Insert as plain text so the model's output can't inject markup or
      // links into the message body.
      const node = document.createTextNode(result.text)
      range.insertNode(node)
      // Put the caret after the inserted text.
      const after = range.cloneRange()
      after.setStartAfter(node)
      after.collapse(true)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(after)
    } catch (err) {
      if (epoch === editEpoch.current) setAiError(errorMessage(err))
    } finally {
      if (epoch === editEpoch.current) {
        aiPending.current = false
        setRewriting(false)
      }
    }
  }

  /**
   * Convert plain text from the model into tame HTML: blank lines → paragraph
   * breaks, single newlines → `<br>`. Keeps the generated output from reading
   * as one run-on wall when the model writes natural paragraph spacing.
   */
  function textToHtml(text: string): string {
    const paragraphs = text
      .replace(/\r\n/g, '\n')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
    return paragraphs
      .map((p) => `<div>${escapeHtml(p).replace(/\n/g, '<br>')}</div>`)
      .join('<div><br></div>')
  }

  async function handleAiGenerate(): Promise<void> {
    if (!draftFeatureOn || aiPending.current || sendingRef.current) return
    const el = editorRef.current
    if (!el) return
    if (!account) {
      setAiError(t('compose.pickAccount'))
      return
    }
    const epoch = editEpoch.current
    const snapshot = el.innerHTML
    aiPending.current = true
    setAiGenerating(true)
    setAiError(null)
    setLateSuggestion(null)

    // Read only the user-authored portion (above the quote) as context —
    // otherwise the model "sees" the original message twice and tends to
    // parrot it back. Restrict to direct children so nested quotes inside
    // the source body (e.g. forwarding a previous reply) don't get matched.
    const quoteEl = el.querySelector(':scope > [data-openmail-quote]') as HTMLElement | null
    const existingText = quoteEl ? extractTextBeforeQuote(el, quoteEl) : el.innerText.trim()

    try {
      const generated = await window.api.ai.draftReply({
        userPrompt: aiPrompt,
        mode,
        from: { name: account.label?.trim() || null, address: account.email },
        existingBodyText: existingText,
        source:
          source && (mode === 'reply' || mode === 'replyAll' || mode === 'forward')
            ? { accountId: source.accountId, uid: source.uid }
            : null
      })
      if (epoch !== editEpoch.current || editorRef.current !== el || !el.isConnected) return
      if (el.innerHTML !== snapshot || sendingRef.current) {
        setLateSuggestion(generated)
        return
      }
      const html = textToHtml(generated)
      // Replace the area above the quote with the generated content; preserve
      // the quote intact below. For new/forward with no quote, wipe + insert.
      if (quoteEl) {
        while (el.firstChild && el.firstChild !== quoteEl) {
          el.removeChild(el.firstChild)
        }
        const wrapper = document.createElement('div')
        wrapper.innerHTML = `${html}<div><br></div>`
        while (wrapper.firstChild) {
          el.insertBefore(wrapper.firstChild, quoteEl)
        }
      } else {
        el.innerHTML = html
      }
      setAiPromptOpen(false)
      setAiPrompt('')
    } catch (err) {
      if (epoch === editEpoch.current) setAiError(errorMessage(err))
    } finally {
      if (epoch === editEpoch.current) {
        aiPending.current = false
        setAiGenerating(false)
      }
    }
  }

  async function handleSend(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (sendingRef.current) return
    if (!account) {
      setError(t('compose.pickAccount'))
      return
    }
    const to = parseAddresses(toInput)
    const cc = parseAddresses(ccInput)
    if (to.length === 0) {
      setError(t('compose.addRecipient'))
      return
    }
    const html = editorRef.current?.innerHTML ?? ''
    const text = editorRef.current?.innerText ?? ''

    sendingRef.current = true
    setSending(true)
    setError(null)
    const draft: EmailDraft = {
      accountId: account.id,
      to,
      cc,
      subject,
      bodyText: text,
      bodyHtml: html || null,
      inReplyToMessageId:
        mode === 'reply' || mode === 'replyAll' ? (source?.messageId ?? null) : null
    }
    try {
      await window.api.messages.send(draft)
      notify.completed(t('compose.sent'))
      onOpenChange(false)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLFormElement>): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      if (!sending) event.currentTarget.requestSubmit()
    }
  }

  const titleLabel =
    mode === 'reply'
      ? t('compose.titleReply')
      : mode === 'replyAll'
        ? t('compose.titleReplyAll')
        : mode === 'forward'
          ? t('compose.titleForward')
          : t('compose.titleNew')

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !sendingRef.current) onOpenChange(next)
      }}
    >
      <DialogContent
        className="flex h-[min(80vh,720px)] max-h-[90vh] flex-col gap-0 p-0 sm:max-w-3xl"
        showCloseButton={false}
      >
        <form onSubmit={handleSend} onKeyDown={handleKeyDown} className="flex h-full flex-col">
          <DialogHeader className="shrink-0 border-b px-5 py-3">
            <DialogTitle className="text-sm font-semibold">{titleLabel}</DialogTitle>
          </DialogHeader>

          <div className="shrink-0 space-y-0 border-b">
            {accounts.length > 1 && (
              <ComposeRow label={t('compose.from')}>
                <Select value={accountId} onValueChange={(v) => setAccountId(v)} disabled={sending}>
                  <SelectTrigger
                    size="sm"
                    className="h-7 border-0 bg-transparent px-1 text-sm shadow-none hover:bg-muted"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.label?.trim() || a.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </ComposeRow>
            )}
            <ComposeRow
              label={t('compose.to')}
              trailing={
                !showCc && (
                  <button
                    type="button"
                    onClick={() => setShowCc(true)}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    {t('compose.cc')}
                  </button>
                )
              }
            >
              <AddressInput
                id="compose-to"
                value={toInput}
                onChange={setToInput}
                accountId={accountId || undefined}
                disabled={sending}
                placeholder={t('compose.addressPlaceholder')}
                className="h-7 border-0 bg-transparent px-1 shadow-none focus-visible:ring-0"
              />
            </ComposeRow>
            {showCc && (
              <ComposeRow label={t('compose.cc')}>
                <AddressInput
                  value={ccInput}
                  onChange={setCcInput}
                  accountId={accountId || undefined}
                  disabled={sending}
                  placeholder={t('compose.addressPlaceholder')}
                  className="h-7 border-0 bg-transparent px-1 shadow-none focus-visible:ring-0"
                />
              </ComposeRow>
            )}
            <ComposeRow label={t('compose.subject')}>
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                disabled={sending}
                placeholder={t('compose.subjectPlaceholder')}
                className="h-7 border-0 bg-transparent px-1 shadow-none focus-visible:ring-0"
              />
            </ComposeRow>
          </div>

          <div className="flex shrink-0 items-center gap-1 border-b px-3 py-1.5">
            <FormatButton label={t('compose.bold')} hotkey="⌘B" onClick={() => exec('bold')}>
              <BoldIcon className="size-4" />
            </FormatButton>
            <FormatButton label={t('compose.italic')} hotkey="⌘I" onClick={() => exec('italic')}>
              <ItalicIcon className="size-4" />
            </FormatButton>
            <FormatButton
              label={t('compose.underline')}
              hotkey="⌘U"
              onClick={() => exec('underline')}
            >
              <UnderlineIcon className="size-4" />
            </FormatButton>
            <span className="mx-1 h-4 w-px bg-border" />
            <FormatButton
              label={t('compose.bulletedList')}
              onClick={() => exec('insertUnorderedList')}
            >
              <ListIcon className="size-4" />
            </FormatButton>
            <FormatButton
              label={t('compose.numberedList')}
              onClick={() => exec('insertOrderedList')}
            >
              <ListOrderedIcon className="size-4" />
            </FormatButton>
            <FormatButton label={t('compose.insertLink')} onClick={insertLink}>
              <Link2Icon className="size-4" />
            </FormatButton>
            {draftFeatureOn && (
              <>
                <span className="mx-1 h-4 w-px bg-border" />
                <FormatButton
                  label={t('compose.draftWithAi')}
                  onClick={() => {
                    setAiPromptOpen((v) => !v)
                    setAiError(null)
                  }}
                >
                  <SparklesIcon className={cn('size-4', aiPromptOpen && 'text-primary')} />
                </FormatButton>
              </>
            )}
            {rewriteFeatureOn && (
              <>
                <span className="mx-1 h-4 w-px bg-border" />
                <FormatButton
                  label={rewriting ? t('compose.rewriting') : t('compose.proofread')}
                  onClick={() => {
                    if (!rewriting) handleRewrite('proofread')
                  }}
                >
                  {rewriting ? (
                    <Loader2Icon className="size-4 animate-spin" />
                  ) : (
                    <PenLineIcon className="size-4" />
                  )}
                </FormatButton>
                <FormatButton
                  label={rewriting ? t('compose.rewriting') : t('compose.rewrite')}
                  onClick={() => {
                    if (!rewriting) handleRewrite('rewrite')
                  }}
                >
                  <WandSparklesIcon className="size-4" />
                </FormatButton>
                <FormatButton
                  label={t('compose.makeShorter')}
                  onClick={() => {
                    if (!rewriting) handleRewrite('shorter')
                  }}
                >
                  <ShrinkIcon className="size-4" />
                </FormatButton>
                <FormatButton
                  label={t('compose.makeFormal')}
                  onClick={() => {
                    if (!rewriting) handleRewrite('formal')
                  }}
                >
                  <BriefcaseIcon className="size-4" />
                </FormatButton>
              </>
            )}
          </div>

          {draftFeatureOn && aiPromptOpen && (
            <div className="shrink-0 border-b bg-muted/30 px-3 py-2">
              <div className="flex items-center gap-2">
                <SparklesIcon className="size-4 shrink-0 text-muted-foreground" />
                <Input
                  id="compose-ai-prompt"
                  autoFocus
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      if (!aiGenerating) handleAiGenerate()
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setAiPromptOpen(false)
                    }
                  }}
                  disabled={aiGenerating}
                  placeholder={
                    mode === 'new' ? t('compose.aiPromptNew') : t('compose.aiPromptReply')
                  }
                  className="h-8 bg-background"
                />
                <Button type="button" size="sm" onClick={handleAiGenerate} disabled={aiGenerating}>
                  {aiGenerating ? <Loader2Icon className="animate-spin" /> : <SparklesIcon />}
                  {aiGenerating ? t('compose.generating') : t('compose.generate')}
                </Button>
                <button
                  type="button"
                  onClick={() => setAiPromptOpen(false)}
                  disabled={aiGenerating}
                  aria-label={t('compose.closeAiPrompt')}
                  className="flex h-8 w-8 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                >
                  <XIcon className="size-4" />
                </button>
              </div>
            </div>
          )}

          {aiError && (
            <div role="alert" className="shrink-0 px-4 py-2 text-xs text-destructive">
              {aiError}
            </div>
          )}
          {lateSuggestion && (
            <div className="shrink-0 space-y-1.5 border-b bg-muted/30 px-4 py-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <p role="status" className="text-muted-foreground">
                  {t('compose.aiSuggestionReady')}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void window.api.app
                      .copyText(lateSuggestion)
                      .then(() => notify.completed(t('compose.aiSuggestionCopied')))
                      .catch((err) => notify.failed(errorMessage(err)))
                  }}
                >
                  {t('compose.copyAiSuggestion')}
                </Button>
              </div>
              <p className="max-h-24 overflow-auto whitespace-pre-wrap">{lateSuggestion}</p>
            </div>
          )}
          {/* biome-ignore lint/a11y/useSemanticElements: contentEditable rich-text body */}
          {/* biome-ignore lint/a11y/useFocusableInteractive: contentEditable div is a textbox by design */}
          <div
            ref={editorRef}
            contentEditable={!sending}
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label={t('compose.messageBodyAria')}
            className={cn(
              'min-h-0 flex-1 overflow-auto px-6 py-4 text-sm leading-6 outline-none',
              sending && 'opacity-60'
            )}
          />

          <div className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3">
            {error ? (
              <div role="alert" className="min-w-0 text-xs text-destructive">
                {error}
              </div>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <span className="sr-only" role="status">
                {sending ? t('compose.sending') : ''}
              </span>
              <DialogClose asChild>
                <Button type="button" variant="outline" disabled={sending}>
                  {t('common.cancel')}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={sending || !account}>
                {sending ? <Loader2Icon className="motion-safe:animate-spin" /> : <SendIcon />}
                {sending ? t('compose.sending') : t('compose.send')}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ComposeRow({
  label,
  children,
  trailing
}: {
  label: string
  children: React.ReactNode
  trailing?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 border-b px-4 py-1 last:border-b-0">
      <Label className="w-14 shrink-0 text-xs font-medium text-muted-foreground">{label}</Label>
      <div className="flex-1 min-w-0">{children}</div>
      {trailing && <div className="shrink-0">{trailing}</div>}
    </div>
  )
}

function FormatButton({
  label,
  hotkey,
  onClick,
  children
}: {
  label: string
  hotkey?: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          // Prevent the editor from losing selection when clicking a format button.
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClick}
          aria-label={label}
          className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        <span>{label}</span>
        {hotkey && <span className="ml-2 opacity-70">{hotkey}</span>}
      </TooltipContent>
    </Tooltip>
  )
}
