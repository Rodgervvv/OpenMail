/**
 * Local verification-code detector and code extractor.
 *
 * The AI is the primary classifier once an endpoint is configured; this local
 * pass seeds the flag/code on ingest and keeps the category usable when AI is
 * not configured. A message must mention a verification/OTP concept near a
 * real code-shaped token. Numbers in URLs, dates, and footer copy are not codes
 * even when the surrounding email talks about verifying an address.
 */
const VERIFICATION_KEYWORD =
  /(?:验证码|驗證碼|校验码|校驗碼|动态码|動態碼|动态密码|動態密碼|登录代码|登入代碼|安全代码|安全代碼|安全码|安全碼|确认码|確認碼|认证码|認證碼|一次性(?:密码|密碼|代码|代碼|口令)|临时(?:密码|密碼|代码|代碼|验证码|驗證碼)|(?:verification|verify|security|login|sign[-\s]?in|authentication|one[-\s]?time|temporary)\s+(?:code|pin|passcode|password)|\bOTP\b|passcode|two[-\s]?factor|\b2FA\b)/i

const CODE_CONTEXT =
  /(?:验证码|驗證碼|校验码|校驗碼|动态码|動態碼|动态密码|動態密碼|登录代码|登入代碼|安全代码|安全代碼|安全码|安全碼|确认码|確認碼|认证码|認證碼|代码|代碼|口令|\b(?:code|pin|passcode|otp)\b)/i

const VERIFY_ACTION =
  /(?:verify|verification|confirm|activate|log[-\s]?in|sign[-\s]?in|register|registration|绑定|綁定|验证|驗證|确认|確認|激活|登录|登入|注册|註冊)/i

const CODE_TOKEN = /(?:^|[^A-Za-z0-9])([A-Za-z0-9]{4,12})(?=[^A-Za-z0-9]|$)/g

/** The code a verification email is delivering, or null when it has none. */
export function extractVerificationCode(
  subject: string | null,
  body: string | null
): string | null {
  const subjectText = visibleText(subject ?? '')
  const bodyText = visibleText(body ?? '')
  const candidates: { token: string; start: number; end: number }[] = []
  for (const match of bodyText.matchAll(CODE_TOKEN)) {
    const token = match[1]
    const end = match.index + match[0].length
    const start = end - token.length
    if (!isPlausibleCodeToken(bodyText, token, start, end)) continue
    candidates.push({ token, start, end })
  }
  for (const { token, start, end } of candidates) {
    if (hasVerificationContext(bodyText, start, end)) return token
  }
  if (VERIFICATION_KEYWORD.test(subjectText)) {
    return candidates[0]?.token ?? null
  }
  return null
}

export function isVerificationEmail(subject: string | null, body: string | null): boolean {
  return extractVerificationCode(subject, body) !== null
}

const SENSITIVE_LOGIN_LANGUAGE =
  /(?:password\s+reset|reset\s+(?:your\s+)?password|magic\s+link|sign[-\s]?in\s+link|login\s+link|verification\s+link|confirm\s+(?:your\s+)?(?:email|account)|重置密码|重設密碼|找回密码|找回密碼|登录链接|登入連結|验证链接|驗證連結|安全验证|安全驗證)/i

/**
 * Conservative local classification used before delivery to an external
 * agent. It is deliberately broader than OTP detection and never treated as
 * proof that a message is safe.
 */
export function isLikelySensitive(subject: string | null, body: string | null): boolean {
  const text = `${subject ?? ''}\n${body ?? ''}`
  return (
    isVerificationEmail(subject, body) ||
    SENSITIVE_LOGIN_LANGUAGE.test(text) ||
    /(?:验证码|驗證碼|一次性密码|一次性密碼|one[-\s]?time\s+(?:password|passcode)|otp\b)/i.test(
      text
    )
  )
}

/** Any code-shaped token delivered with one-time verification language. */
export function extractVerificationToken(
  subject: string | null,
  body: string | null
): string | null {
  return extractVerificationCode(subject, body)
}

/** Fallback code lookup for AI-flagged verification mail without a keyword. */
export function extractAnyVerificationCode(body: string | null): string | null {
  const bodyText = visibleText(body ?? '')
  for (const match of bodyText.matchAll(CODE_TOKEN)) {
    const token = match[1]
    const end = match.index + match[0].length
    const start = end - token.length
    if (isPlausibleCodeToken(bodyText, token, start, end)) return token
  }
  return null
}

function visibleText(raw: string): string {
  let text = raw
  if (/<[a-z!/][^>]*>/i.test(text)) {
    text = text
      .replace(/<head[\s\S]*?<\/head>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/\balt\s*=\s*(["'])([\s\S]*?)\1/gi, ' $2 ')
      .replace(
        /<\/?(?:div|p|tr|td|th|table|tbody|thead|li|ul|ol|h[1-6]|br|hr|section|article|header|footer|pre|blockquote|center)\b[^>]*>/gi,
        ' '
      )
      .replace(/<[^>]*>/g, '')
    text = text.replace(/&(?:nbsp|zwnj|zwj);/gi, ' ')
  }
  return text
    .replace(/\b(?:https?|ftp):\/\/[^\s<>"'()[\]{}]+/gi, ' ')
    .replace(/\bwww\.[^\s<>"'()[\]{}]+/gi, ' ')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
}

function isPlausibleCodeToken(text: string, token: string, start: number, end: number): boolean {
  const hasDigit = /\d/.test(token)
  if (!hasDigit) {
    if (token.length < 4 || token.length > 12) return false
    if (!/[A-Z]/.test(token) || /^[A-Z][a-z]+$/.test(token)) return false
    const labeledBefore = text.slice(Math.max(0, start - 16), start)
    if (
      !/(?:验证码|驗證碼|校验码|校驗碼|动态码|動態碼|安全代码|安全代碼|安全码|安全碼|确认码|確認碼|一次性(?:密码|密碼|代码|代碼)|\b(?:code|pin|passcode|otp)\b)[\s:：是为為-]*$/i.test(
        labeledBefore
      )
    ) {
      return false
    }
    if (!/^[ \t]*(?:$|[\r\n.,!?])/.test(text.slice(end))) return false
  }
  const digitsOnly = /^\d+$/.test(token)
  if (digitsOnly && (token.length < 4 || token.length > 10)) return false
  if (!digitsOnly && (token.length < 4 || token.length > 12)) return false
  const previous = text[start - 1] ?? ''
  const next = text[end] ?? ''
  if (previous === '_' || next === '_') return false
  if (/[-.:/]/.test(previous) && /[A-Za-z0-9]/.test(text[start - 2] ?? '')) return false
  if (/[-.:/]/.test(next) && /[A-Za-z0-9]/.test(text[end + 1] ?? '')) return false
  if (/^(?:19|20)\d{2}$/.test(token)) return false
  if (
    /^\d{8}$/.test(token) &&
    /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(token)
  ) {
    return false
  }
  return true
}

function hasVerificationContext(body: string, start: number, end: number): boolean {
  const strongBefore = body.slice(Math.max(0, start - 80), start)
  if (VERIFICATION_KEYWORD.test(strongBefore)) return true
  const after = body.slice(end, end + 56)
  if (
    /^\s*(?:(?:is|are)\s+(?:your|the)?\s*[^\n]{0,28}?(?:verification\s+code|verify\s+code|security\s+code|login\s+code|sign[-\s]?in\s+code|authentication\s+code|one[-\s]?time\s+(?:password|passcode|code)|code)(?![A-Za-z])|(?:为|為|是)\s*(?:您?的|你的)?\s*[^\n]{0,28}?(?:验证码|驗證碼|安全码|安全碼|代码|代碼)|[:：-]\s*(?:your\s+)?(?:verification\s+code|verify\s+code|security\s+code|login\s+code|sign[-\s]?in\s+code|authentication\s+code|one[-\s]?time\s+(?:password|passcode|code)|验证码|驗證碼|安全码|安全碼|代码|代碼)(?![A-Za-z]))/i.test(
      after
    )
  ) {
    return true
  }
  if (!VERIFY_ACTION.test(body.slice(Math.max(0, start - 120), end + 120))) return false
  const codeBefore = body.slice(Math.max(0, start - 48), start)
  return CODE_CONTEXT.test(codeBefore)
}

const LEGACY_VERIFICATION_KEYWORD =
  /(验证码|驗證碼|校验码|校驗碼|动态码|動態碼|动态密码|登录代码|登入代碼|安全代码|安全代碼|verification\s+code|verify\s+code|security\s+code|login\s+code|sign[-\s]?in\s+code|authentication\s+code|one[-\s]?time\s+(?:password|passcode|code)|\bOTP\b|passcode|two[-\s]?factor|\b2FA\b|verify\s+your\s+(?:email|account|identity|sign[-\s]?in))/i

const LEGACY_DIGIT_CODE = /(?:^|[^\d])(\d{4,10})(?=[^\d]|$)/
const LEGACY_WORD_TOKEN = /(?:^|[^A-Za-z0-9])([A-Za-z0-9-]{4,12})(?=[^A-Za-z0-9-]|$)/g

function legacyVerificationCode(subject: string | null, body: string | null): string | null {
  const subjectText = subject ?? ''
  const bodyText = body ?? ''
  if (
    !LEGACY_VERIFICATION_KEYWORD.test(subjectText) &&
    !LEGACY_VERIFICATION_KEYWORD.test(bodyText)
  ) {
    return null
  }
  for (const match of bodyText.matchAll(LEGACY_WORD_TOKEN)) {
    const token = match[1]
    if (LEGACY_DIGIT_CODE.test(token)) return token
    if (/[A-Za-z]/.test(token) && /[0-9]/.test(token)) return token
  }
  return null
}

function isCalendarCode(code: string): boolean {
  return (
    /^(?:19|20)\d{2}$/.test(code) ||
    /^(?:19|20)\d{2}[-/](?:0?[1-9]|1[0-2])[-/](?:0?[1-9]|[12]\d|3[01])$/.test(code) ||
    /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(code)
  )
}

export function repairStoredVerification(
  subject: string | null,
  body: string | null,
  storedCode: string | null | undefined
): { isVerification: boolean; verificationCode: string | null } | null {
  const stored = storedCode?.trim() || null
  const next = extractVerificationCode(subject, body)
  if (next !== null) {
    if (next === stored) return null
    return { isVerification: true, verificationCode: next }
  }
  if (!stored) return null
  const raw = body ?? ''
  const lowerStored = stored.toLowerCase()
  const stripped =
    raw.toLowerCase().includes(lowerStored) && !visibleText(raw).toLowerCase().includes(lowerStored)
  if (legacyVerificationCode(subject, raw) === stored || isCalendarCode(stored) || stripped) {
    return { isVerification: false, verificationCode: null }
  }
  return null
}

/**
 * Resolve the verification state from local detection plus the model verdict.
 * Either signal is enough. A code is also treated as positive evidence so a
 * stale or contradictory local verdict cannot re-expose verification mail.
 */
export function resolveVerification(
  subject: string | null,
  body: string | null,
  modelFlagged: boolean
): { isVerification: boolean; verificationCode: string | null } {
  const localCode = extractVerificationToken(subject, body)
  if (localCode) return { isVerification: true, verificationCode: localCode }
  if (modelFlagged) {
    return {
      isVerification: true,
      verificationCode: extractAnyVerificationCode(body)
    }
  }
  return { isVerification: false, verificationCode: null }
}

/** Normalize a code returned by the model so only the token is stored. */
export function normalizeVerificationCode(raw: string | null | undefined): string | null {
  if (!raw) return null
  const match = raw.trim().match(/\b[A-Za-z0-9]{3,10}\b/)
  return match ? match[0] : null
}
