/**
 * Local verification-code detector and code extractor.
 *
 * The AI is the primary classifier once an endpoint is configured; this local
 * pass seeds the flag/code on ingest and keeps the category usable when AI is
 * not configured. A message must mention a verification/OTP concept *and*
 * carry a numeric or alphanumeric code in its body; either signal alone is
 * too noisy.
 */
const VERIFICATION_KEYWORD =
  /(验证码|驗證碼|校验码|校驗碼|动态码|動態碼|动态密码|登录代码|登入代碼|安全代码|安全代碼|verification\s+code|verify\s+code|security\s+code|login\s+code|sign[-\s]?in\s+code|authentication\s+code|one[-\s]?time\s+(?:password|passcode|code)|\bOTP\b|passcode|two[-\s]?factor|\b2FA\b|verify\s+your\s+(?:email|account|identity|sign[-\s]?in))/i

const DIGIT_CODE = /(?:^|[^\d])(\d{4,10})(?=[^\d]|$)/
const WORD_TOKEN = /(?:^|[^A-Za-z0-9])([A-Za-z0-9-]{4,12})(?=[^A-Za-z0-9-]|$)/g

/** The code a verification email is delivering, or null when it has none. */
export function extractVerificationCode(
  subject: string | null,
  body: string | null
): string | null {
  const subjectText = subject ?? ''
  const bodyText = body ?? ''
  if (!VERIFICATION_KEYWORD.test(subjectText) && !VERIFICATION_KEYWORD.test(bodyText)) {
    return null
  }
  return firstCodeToken(bodyText, true)
}

export function isVerificationEmail(subject: string | null, body: string | null): boolean {
  return extractVerificationCode(subject, body) !== null
}

/** Any code-shaped token delivered with one-time verification language. */
export function extractVerificationToken(
  subject: string | null,
  body: string | null
): string | null {
  const subjectText = subject ?? ''
  const bodyText = body ?? ''
  if (!VERIFICATION_KEYWORD.test(subjectText) && !VERIFICATION_KEYWORD.test(bodyText)) {
    return null
  }
  return firstCodeToken(bodyText, true)
}

/** Fallback code lookup for AI-flagged verification mail without a keyword. */
export function extractAnyVerificationCode(body: string | null): string | null {
  return firstCodeToken(body, true)
}

function firstCodeToken(body: string | null, includeLetters: boolean): string | null {
  const bodyText = body ?? ''
  for (const match of bodyText.matchAll(WORD_TOKEN)) {
    const token = match[1]
    if (DIGIT_CODE.test(token)) return token
    if (includeLetters && /[A-Za-z]/.test(token) && /[0-9]/.test(token)) return token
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
