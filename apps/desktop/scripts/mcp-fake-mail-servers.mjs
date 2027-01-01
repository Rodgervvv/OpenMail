import net from 'node:net'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function internalDateString(ms) {
  const d = new Date(ms)
  const day = String(d.getDate()).padStart(2, '0')
  const h = String(d.getHours()).padStart(2, '0')
  const m = String(d.getMinutes()).padStart(2, '0')
  const s = String(d.getSeconds()).padStart(2, '0')
  const off = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  const oh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')
  const om = String(Math.abs(off) % 60).padStart(2, '0')
  return `"${day}-${MONTHS[d.getMonth()]}-${d.getFullYear()} ${h}:${m}:${s} ${sign}${oh}${om}"`
}

function q(value) {
  const s = String(value ?? '')
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function hasAsciiControl(value) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if ((code <= 31 && code !== 9) || code === 127) return true
  }
  return false
}

function literalOrQuoted(value) {
  const s = String(value ?? '')
  if (hasAsciiControl(s) || s.length > 200) {
    return `{${Buffer.byteLength(s)}}\r\n${s}`
  }
  return q(s)
}

// Tokenize an IMAP command line into strings / nested arrays (for parenthesized lists).
function tokenizeLine(line) {
  const tokens = []
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === ' ' || ch === '\t') {
      i++
      continue
    }
    if (ch === '(' || ch === ')' || ch === '[' || ch === ']') {
      tokens.push(ch)
      i++
      continue
    }
    if (ch === '"') {
      let j = i + 1
      let out = ''
      while (j < line.length) {
        if (line[j] === '\\') {
          out += line[j + 1] ?? ''
          j += 2
          continue
        }
        if (line[j] === '"') break
        out += line[j]
        j++
      }
      tokens.push({ str: out })
      i = j + 1
      continue
    }
    // BODY[...] sections: treat as raw atom until whitespace outside brackets/parens
    let j = i
    let depth = 0
    while (j < line.length) {
      if (line[j] === '[') depth++
      else if (line[j] === ']') depth--
      if (depth === 0 && (line[j] === ' ' || line[j] === '(' || line[j] === ')')) break
      j++
    }
    tokens.push(line.slice(i, j))
    i = j
  }
  return tokens
}

function textOf(tok) {
  return tok && typeof tok === 'object' && 'str' in tok ? tok.str : String(tok ?? '')
}

function parseHeaderFields(raw) {
  const map = new Map()
  const lines = raw.split(/\r?\n/)
  let last = null
  for (const line of lines) {
    if (!line) continue
    if (/^\s/.test(line) && last) {
      map.set(last, `${map.get(last)}\r\n${line}`)
      continue
    }
    const idx = line.indexOf(':')
    if (idx > 0) {
      last = line.slice(0, idx).trim().toLowerCase()
      map.set(last, line.slice(idx + 1).trim())
    }
  }
  return map
}

function makeMessage(rawBuf, { flags = [], internalDateMs = Date.now(), uid }) {
  const raw = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(String(rawBuf))
  const str = raw.toString('utf8')
  const sepIdx =
    str.indexOf('\r\n\r\n') !== -1 ? str.indexOf('\r\n\r\n') + 4 : str.indexOf('\n\n') + 2
  const headersRaw = str.slice(0, sepIdx)
  const body = str.slice(sepIdx)
  const h = parseHeaderFields(headersRaw)
  const subject = h.get('subject') ?? ''
  const fromRaw = h.get('from') ?? ''
  const toRaw = h.get('to') ?? ''
  const ccRaw = h.get('cc') ?? ''
  const messageId = (h.get('message-id') ?? `<uid-${uid}@local>`).replace(/^<|>$/g, '')
  const inReplyTo = (h.get('in-reply-to') ?? '').replace(/^<|>$/g, '')
  const dateMatch = h.get('date')
  const dateMs = internalDateMs
  const parseAddr = (rawVal) => {
    if (!rawVal) return []
    return rawVal
      .split(',')
      .map((part) => {
        const m = /^(.*?)\s*<([^>]+)>/.exec(part.trim())
        if (m) return { name: m[1].replace(/^"|"$/g, '').trim() || null, address: m[2].trim() }
        const email = part.trim()
        return email ? { name: null, address: email } : null
      })
      .filter(Boolean)
  }
  const fromList = parseAddr(fromRaw)
  const toList = parseAddr(toRaw)
  const ccList = parseAddr(ccRaw)
  const flagsSet = new Set(flags)
  return {
    uid,
    raw,
    flags: flagsSet,
    internalDateMs,
    messageId,
    inReplyTo,
    subject,
    bodyText: body,
    fromList,
    toList,
    ccList,
    headersRaw,
    body,
    dateHeader: dateMatch ? new Date(dateMatch).toUTCString() : new Date(dateMs).toUTCString()
  }
}

function addrEnvelope(list) {
  if (!list.length) return 'NIL'
  const items = list.map(
    (a) =>
      `(${a.name ? q(a.name) : 'NIL'} NIL ${q(a.address.split('@')[0])} ${q(a.address.split('@')[1] ?? 'local')})`
  )
  return `(${items.join(' ')})`
}

function envelopeSexp(m) {
  const id = m.messageId ? `<${m.messageId}>` : ''
  const inReply = m.inReplyTo ? `<${m.inReplyTo}>` : ''
  return `(${q(new Date(m.internalDateMs).toUTCString())} ${m.subject ? literalOrQuoted(m.subject) : 'NIL'} ${addrEnvelope(m.fromList)} ${addrEnvelope(m.fromList)} ${addrEnvelope(m.fromList)} ${addrEnvelope(m.toList)} ${addrEnvelope(m.ccList)} NIL ${inReply ? q(inReply) : 'NIL'} ${id ? q(id) : 'NIL'})`
}

function splitHeaderBody(raw) {
  const crlf = raw.indexOf('\r\n\r\n')
  if (crlf !== -1) return { headersRaw: raw.slice(0, crlf + 2), body: raw.slice(crlf + 4) }
  const lf = raw.indexOf('\n\n')
  if (lf !== -1) return { headersRaw: raw.slice(0, lf), body: raw.slice(lf + 2) }
  return { headersRaw: raw, body: '' }
}

function headerParam(headerVal, paramName) {
  if (!headerVal) return null
  const re = new RegExp(`(?:^|;|\\s)${paramName}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i')
  const m = re.exec(headerVal)
  if (!m) return null
  return m[1] !== undefined ? m[1] : m[2]
}

function bodyStructureSexp(rawMsg) {
  const { headersRaw, body } = splitHeaderBody(String(rawMsg ?? ''))
  const h = parseHeaderFields(headersRaw)
  const ct = (h.get('content-type') || 'text/plain').trim()
  const mimeType = (ct.split(';')[0] || 'text/plain').trim().toLowerCase()
  const [typePart, subPart] = mimeType.split('/')
  const type = (typePart || 'text').toUpperCase()
  const subtype = (subPart || 'plain').toUpperCase()
  const charset = headerParam(ct, 'charset') || 'utf-8'
  const encoding = (h.get('content-transfer-encoding') || '7bit').toUpperCase()

  if (type === 'MULTIPART') {
    const boundary = headerParam(ct, 'boundary')
    if (boundary) {
      const segments = body.split(
        new RegExp(`--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?`)
      )
      const childParts = []
      for (const seg of segments) {
        const trimmed = seg.replace(/^\r?\n/, '')
        if (!trimmed.trim()) continue
        if (/^--/.test(trimmed)) continue
        childParts.push(bodyStructureSexp(trimmed))
      }
      if (childParts.length > 0) {
        return `(${childParts.join(' ')} ${q(subtype)} ("BOUNDARY" ${q(boundary)}) NIL NIL NIL)`
      }
    }
  }

  const params = `("CHARSET" ${q(charset)})`
  const byteLen = Buffer.byteLength(body, 'utf8')
  const lineCount = Math.max(1, body.split('\n').length)
  const cd = h.get('content-disposition') || ''
  const filename = headerParam(cd, 'filename') || headerParam(ct, 'name')
  const disp = cd
    ? `(${q(cd.split(';')[0].trim().toUpperCase())} ${filename ? `("FILENAME" ${q(filename)})` : 'NIL'})`
    : filename
      ? `("ATTACHMENT" ("FILENAME" ${q(filename)}))`
      : 'NIL'

  if (type === 'TEXT') {
    return `("TEXT" "${subtype}" ${params} NIL NIL "${encoding}" ${byteLen} ${lineCount} NIL ${disp} NIL NIL)`
  }
  return `("${type}" "${subtype}" NIL NIL NIL "${encoding}" ${byteLen} NIL ${disp} NIL NIL)`
}

function parseSearchCriteria(tokens, startIdx, ctx) {
  // Returns { predicate: (msg) => boolean, nextIdx }
  const filters = []
  let i = startIdx
  if (tokens[i] && textOf(tokens[i]).toUpperCase() === 'CHARSET') {
    i += 2
  }
  const parseOne = (idx) => {
    const tok = tokens[idx]
    if (tok === '(') {
      const sub = []
      let j = idx + 1
      let depth = 1
      while (j < tokens.length && depth > 0) {
        if (tokens[j] === '(') depth++
        else if (tokens[j] === ')') {
          depth--
          if (depth === 0) break
        }
        sub.push(tokens[j])
        j++
      }
      const { predicate } = parseSearchCriteria(sub, 0, ctx)
      return { predicate, next: j + 1 }
    }
    const key = textOf(tok).toUpperCase()
    idx++
    if (key === 'ALL') return { predicate: () => true, next: idx }
    if (key === 'UID') {
      const range = textOf(tokens[idx++])
      const uids = expandSeqRange(range, ctx.allMessages)
      return { predicate: (m) => uids.has(m.uid), next: idx }
    }
    if (key === 'SEEN') return { predicate: (m) => m.flags.has('\\Seen'), next: idx }
    if (key === 'UNSEEN') return { predicate: (m) => !m.flags.has('\\Seen'), next: idx }
    if (key === 'FLAGGED') return { predicate: (m) => m.flags.has('\\Flagged'), next: idx }
    if (key === 'UNFLAGGED') return { predicate: (m) => !m.flags.has('\\Flagged'), next: idx }
    if (key === 'ANSWERED') return { predicate: (m) => m.flags.has('\\Answered'), next: idx }
    if (key === 'UNANSWERED') return { predicate: (m) => !m.flags.has('\\Answered'), next: idx }
    if (key === 'DRAFT') return { predicate: (m) => m.flags.has('\\Draft'), next: idx }
    if (key === 'SINCE') {
      const d = Date.parse(textOf(tokens[idx++])) || 0
      return { predicate: (m) => m.internalDateMs >= d - 86_400_000, next: idx }
    }
    if (key === 'BEFORE') {
      const d = Date.parse(textOf(tokens[idx++])) || Date.now()
      return { predicate: (m) => m.internalDateMs < d, next: idx }
    }
    if (['SUBJECT', 'FROM', 'TO', 'CC', 'BCC', 'BODY', 'TEXT'].includes(key)) {
      const needle = textOf(tokens[idx++]).toLowerCase()
      return {
        predicate: (m) => {
          const hay =
            key === 'SUBJECT'
              ? m.subject
              : key === 'FROM'
                ? m.fromList.map((a) => `${a.name ?? ''} ${a.address}`).join(' ')
                : key === 'TO'
                  ? m.toList.map((a) => a.address).join(' ')
                  : key === 'BODY'
                    ? m.body
                    : m.raw.toString('utf8')
          return hay.toLowerCase().includes(needle)
        },
        next: idx
      }
    }
    if (key === 'OR') {
      const left = parseOne(idx)
      const right = parseOne(left.next)
      return { predicate: (m) => left.predicate(m) || right.predicate(m), next: right.next }
    }
    if (key === 'NOT') {
      const sub = parseOne(idx)
      return { predicate: (m) => !sub.predicate(m), next: sub.next }
    }
    if (key === 'HEADER') {
      const field = textOf(tokens[idx++]).toLowerCase()
      const value = textOf(tokens[idx++]).toLowerCase().replace(/^<|>$/g, '')
      return {
        predicate: (m) => {
          const headers = parseHeaderFields(m.headersRaw)
          const actual = (headers.get(field) ?? '').toLowerCase().replace(/^<|>$/g, '')
          return actual.includes(value)
        },
        next: idx
      }
    }
    // Numeric sequence set or unknown keyword with optional value
    if (/^[\d:,]+$/.test(key)) {
      const seqs = expandSeqRange(key, ctx.allMessages)
      return { predicate: (m) => seqs.has(m.uid), next: idx }
    }
    return { predicate: () => true, next: idx }
  }

  while (i < tokens.length) {
    if (tokens[i] === ')') {
      i++
      continue
    }
    const r = parseOne(i)
    filters.push(r.predicate)
    i = r.next
  }
  return { predicate: (m) => filters.every((fn) => fn(m)), next: i }
}

function expandSeqRange(rangeStr, allMessages) {
  const out = new Set()
  for (const part of rangeStr.split(',')) {
    const [aRaw, bRaw] = part.split(':')
    let a = Number(aRaw)
    let b = bRaw !== undefined ? (bRaw === '*' ? Number.MAX_SAFE_INTEGER : Number(bRaw)) : a
    if (bRaw === undefined && aRaw === '*') {
      const maxUid = allMessages.reduce((m, x) => Math.max(m, x.uid), 0)
      if (maxUid) out.add(maxUid)
      continue
    }
    if (a > b) [a, b] = [b, a]
    for (const m of allMessages) {
      if (m.uid >= a && m.uid <= b) out.add(m.uid)
    }
  }
  return out
}

export async function startFakeMailServer() {
  const userMailboxes = new Map() // user -> Map<path, mb>
  const stats = {
    imapCommands: [],
    smtpDeliveries: [],
    smtpAttempts: 0,
    bodyPeekOnly: true,
    nonPeekBodyCommands: [],
    expunges: 0
  }

  function createMailboxFor(map, path, specialFlags = []) {
    const key = path.toUpperCase() === 'INBOX' ? 'INBOX' : path
    const existing = map.get(key)
    if (existing) return existing
    const mb = {
      path: key,
      uidValidity: 1000 + Math.floor(Math.random() * 50000),
      uidNext: 1,
      flags: new Set([
        '\\Seen',
        '\\Answered',
        '\\Flagged',
        '\\Deleted',
        '\\Draft',
        '\\Recent',
        ...specialFlags
      ]),
      specialFlags,
      messages: []
    }
    map.set(key, mb)
    return mb
  }

  function mailboxesForUser(user) {
    let map = userMailboxes.get(user)
    if (!map) {
      map = new Map()
      for (const [path, flags] of [
        ['INBOX', []],
        ['Sent', ['\\Sent']],
        ['Drafts', ['\\Drafts']],
        ['Archive', ['\\Archive']],
        ['Trash', ['\\Trash']],
        ['Junk', ['\\Junk']],
        ['Projects', []],
        ['Contracts', []]
      ]) {
        createMailboxFor(map, path, flags)
      }
      userMailboxes.set(user, map)
    }
    return map
  }

  function deliverRawToSent(user, raw) {
    const map = mailboxesForUser(user)
    const mb = createMailboxFor(map, 'Sent', ['\\Sent'])
    const uid = mb.uidNext++
    mb.messages.push(makeMessage(raw, { uid, flags: ['\\Seen'], internalDateMs: Date.now() }))
  }

  const accounts = new Map() // user -> accountId

  // Test hook: hold the next IMAP APPEND so tests can interleave a concurrent
  // edit while an upload is in flight.
  let imapDelayNextAppendMs = 0

  // SMTP server
  let smtpDropNextAfterData = false
  const smtpServer = net.createServer((socket) => {
    let buffer = ''
    let inData = false
    let dataBuf = ''
    let mailFrom = ''
    let rcptTos = []
    socket.write('220 127.0.0.1 ESMTP FakeMail ready\r\n')
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      while (true) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n')
          if (endIdx === -1) return
          dataBuf += buffer.slice(0, endIdx)
          buffer = buffer.slice(endIdx + 5)
          inData = false
          const unDot = dataBuf.replace(/\r\n\./g, '\r\n.')
          // Actually RFC5321 dot-stuffing removes one leading dot on lines starting with '..'
          const clean = unDot.replace(/(^|\r\n)\.\./g, '$1.')
          stats.smtpAttempts += 1
          if (smtpDropNextAfterData) {
            smtpDropNextAfterData = false
            socket.destroy()
            return
          }
          stats.smtpDeliveries.push({
            raw: clean,
            at: Date.now(),
            drop: false,
            from: mailFrom,
            to: [...rcptTos]
          })
          const senderKey = mailFrom || 'default'
          deliverRawToSent(senderKey, clean)
          for (const rcpt of rcptTos) {
            if (rcpt !== senderKey && userMailboxes.has(rcpt)) {
              const inb = createMailboxFor(userMailboxes.get(rcpt), 'INBOX')
              const nextUid = inb.uidNext++
              inb.messages.push(
                makeMessage(clean, { uid: nextUid, flags: [], internalDateMs: Date.now() })
              )
            }
          }
          mailFrom = ''
          rcptTos = []
          socket.write('250 2.0.0 Ok: queued as FAKE1\r\n')
          continue
        }
        const nl = buffer.indexOf('\r\n')
        if (nl === -1) return
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 2)
        const verb = line.split(' ')[0].toUpperCase()
        if (verb === 'EHLO' || verb === 'HELO') {
          socket.write('250-localhost\r\n250-AUTH LOGIN PLAIN\r\n250 8BITMIME\r\n')
        } else if (verb === 'AUTH') {
          socket.write('235 2.7.0 Authentication successful\r\n')
        } else if (verb === 'MAIL') {
          const m = /<([^>]+)>/.exec(line)
          mailFrom = m ? m[1].trim() : (line.split(':')[1]?.trim() ?? '')
          socket.write('250 2.1.0 Ok\r\n')
        } else if (verb === 'RCPT') {
          const m = /<([^>]+)>/.exec(line)
          if (m) rcptTos.push(m[1].trim())
          socket.write('250 2.1.0 Ok\r\n')
        } else if (verb === 'DATA') {
          inData = true
          dataBuf = ''
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n')
        } else if (verb === 'QUIT') {
          socket.write('221 Bye\r\n')
          socket.end()
          return
        } else if (verb === 'RSET' || verb === 'NOOP') {
          socket.write('250 OK\r\n')
        } else {
          socket.write('502 Command not implemented\r\n')
        }
      }
    })
    socket.on('error', () => {})
  })

  // IMAP server (per-connection session state is independent of mailbox content)
  const imapServer = net.createServer((socket) => {
    let buf = Buffer.alloc(0)
    let selected = null
    let selectedReadOnly = false
    let currentUser = 'default'

    const mailboxes = () => mailboxesForUser(currentUser)
    const findMailbox = (path) => {
      const map = mailboxes()
      if (path.toUpperCase() === 'INBOX') return map.get('INBOX')
      for (const [k, mb] of map) if (k.toUpperCase() === path.toUpperCase()) return mb
      return null
    }
    const createMailbox = (path, specialFlags = []) =>
      createMailboxFor(mailboxes(), path, specialFlags)

    const write = (s) => {
      if (!socket.destroyed) socket.write(s)
    }

    const sendFetchFor = (m, seqNum, specStr) => {
      // Parse items inside parens (or single item)
      const inner = specStr.startsWith('(') ? specStr.slice(1, -1) : specStr
      const parts = []
      let cur = ''
      let depth = 0
      const items = []
      for (let i = 0; i < inner.length; i++) {
        const c = inner[i]
        if (c === '(') depth++
        if (c === ')') depth--
        if (c === ' ' && depth === 0) {
          if (cur) items.push(cur)
          cur = ''
        } else {
          cur += c
        }
      }
      if (cur) items.push(cur)

      let responseBody = null
      let responseLabel = null
      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx]
        const up = item.toUpperCase()
        if (up === 'UID') parts.push(`UID ${m.uid}`)
        else if (up === 'FLAGS') parts.push(`FLAGS (${[...m.flags].join(' ')})`)
        else if (up === 'INTERNALDATE')
          parts.push(`INTERNALDATE ${internalDateString(m.internalDateMs)}`)
        else if (up === 'ENVELOPE') parts.push(`ENVELOPE ${envelopeSexp(m)}`)
        else if (up === 'BODYSTRUCTURE')
          parts.push(`BODYSTRUCTURE ${bodyStructureSexp(m.raw.toString('utf8'))}`)
        else if (up.startsWith('BODY.PEEK[') || up.startsWith('BODY[')) {
          const isPeek = up.startsWith('BODY.PEEK[')
          if ((!isPeek && item.toUpperCase() !== 'BODY[]') || (!isPeek && /BODY\[1/.test(up))) {
            // BODY[...] without PEEK on content (not HEADER-only) sets \Seen
            if (!up.startsWith('BODY[HEADER')) {
              m.flags.add('\\Seen')
              stats.bodyPeekOnly = false
              stats.nonPeekBodyCommands.push(item)
            }
          }
          const close = item.indexOf(']')
          const section = item
            .slice(close + 1)
            .replace(/^<.*$/, '')
            .trim()
          let payload = m.raw
          let label = item.slice(0, close + 1).replace(/^BODY\.PEEK/i, 'BODY')
          if (section === '') {
            payload = m.raw
            label = 'BODY[]'
          } else if (section.toUpperCase().startsWith('HEADER.FIELDS')) {
            const mFields = /\(([^)]+)\)/.exec(section)
            const names = (mFields ? mFields[1] : '')
              .split(/\s+/)
              .filter(Boolean)
              .map((x) => x.toLowerCase())
            const allH = parseHeaderFields(m.headersRaw)
            const filtered = names
              .map((n) => {
                const v = allH.get(n)
                if (!v) return ''
                const orig = m.headersRaw
                  .split(/\r?\n/)
                  .find((l) => l.toLowerCase().startsWith(`${n}:`))
                return orig || `${n}: ${v}`
              })
              .filter(Boolean)
              .join('\r\n')
            payload = Buffer.from(`${filtered}\r\n\r\n`, 'utf8')
          } else if (section.toUpperCase() === 'HEADER') {
            payload = Buffer.from(m.headersRaw, 'utf8')
          }
          responseBody = payload
          responseLabel = label
        }
      }
      let out = `* ${seqNum} FETCH (${parts.join(' ')}`
      if (responseBody !== null) {
        out += ` ${responseLabel} {${responseBody.length}}\r\n`
      } else {
        out += ')\r\n'
      }
      write(out)
      if (responseBody !== null) {
        write(responseBody)
        write(')\r\n')
      }
    }

    const handleLine = async (rawLine, literalBuffers) => {
      const tagMatch = /^(\S+)\s+([\s\S]*)$/.exec(rawLine)
      if (!tagMatch) return
      const [, tag, rest] = tagMatch
      const tokens = tokenizeLine(rest)
      const verbRaw = textOf(tokens[0] ?? '').toUpperCase()
      const verb = verbRaw === 'UID' ? `UID ${textOf(tokens[1] ?? '').toUpperCase()}` : verbRaw
      const argStart = verbRaw === 'UID' ? 2 : 1
      const rawCommandUpper = rest.toUpperCase()
      if (verbRaw !== 'LOGIN' && verbRaw !== 'AUTHENTICATE') {
        stats.imapCommands.push(rawLine.slice(0, 300))
      }
      if (
        !verb.startsWith('UID') &&
        rawCommandUpper.includes('BODY[') &&
        !rawCommandUpper.includes('BODY.PEEK[')
      ) {
        if (!rawCommandUpper.includes('BODY[HEADER')) {
          stats.bodyPeekOnly = false
          stats.nonPeekBodyCommands.push(rawLine.slice(0, 120))
        }
      }

      const argTokens = tokens.slice(argStart)

      if (verb === 'CAPABILITY') {
        write(
          `* CAPABILITY IMAP4rev1 IMAP4rev2 UIDPLUS MOVE SPECIAL-USE IDLE NAMESPACE LITERAL+ SASL-IR\r\n${tag} OK CAPABILITY completed\r\n`
        )
        return
      }
      if (verb === 'NOOP') {
        write(`${tag} OK NOOP completed\r\n`)
        return
      }
      if (verb === 'ID') {
        write(`* ID ("name" "FakeMail")\r\n${tag} OK ID completed\r\n`)
        return
      }
      if (verb === 'LOGIN') {
        currentUser = textOf(argTokens[0]) || 'default'
        mailboxesForUser(currentUser)
        write(`${tag} OK LOGIN completed\r\n`)
        return
      }
      if (verb === 'AUTHENTICATE') {
        write(`${tag} OK AUTHENTICATE completed\r\n`)
        return
      }
      if (verb === 'NAMESPACE') {
        write(`* NAMESPACE (("" "/")) NIL NIL\r\n${tag} OK NAMESPACE completed\r\n`)
        return
      }
      if (verb === 'ENABLE') {
        write(`* ENABLED CONDSTORE\r\n${tag} OK ENABLE completed\r\n`)
        return
      }
      if (verb === 'LIST') {
        const pattern = textOf(argTokens[argTokens.length - 1] ?? '*')
        const matches = [...mailboxes().values()].filter((mb) => {
          if (pattern === '*' || pattern === '"*"' || pattern === '%') return true
          const clean = pattern.replace(/^"|"$/g, '')
          return clean.endsWith('*')
            ? mb.path.startsWith(clean.slice(0, -1))
            : mb.path.toUpperCase() === clean.toUpperCase()
        })
        for (const mb of matches) {
          const flags = ['\\HasNoChildren', ...mb.specialFlags].join(' ')
          write(`* LIST (${flags}) "/" ${q(mb.path)}\r\n`)
        }
        write(`${tag} OK LIST completed\r\n`)
        return
      }
      if (verb === 'LSUB') {
        write(`${tag} OK LSUB completed\r\n`)
        return
      }
      if (verb === 'CREATE') {
        const name = textOf(argTokens[0])
        if (findMailbox(name)) {
          write(`${tag} NO Mailbox exists\r\n`)
          return
        }
        createMailbox(name)
        write(`${tag} OK CREATE completed\r\n`)
        return
      }
      if (verb === 'RENAME') {
        const oldName = textOf(argTokens[0])
        const newName = textOf(argTokens[1])
        const mb = findMailbox(oldName)
        if (!mb) {
          write(`${tag} NO Mailbox missing\r\n`)
          return
        }
        mailboxes().delete(mb.path)
        mb.path = newName
        mailboxes().set(newName, mb)
        write(`${tag} OK RENAME completed\r\n`)
        return
      }
      if (verb === 'DELETE') {
        const name = textOf(argTokens[0])
        const mb = findMailbox(name)
        if (mb) mailboxes().delete(mb.path)
        write(`${tag} OK DELETE completed\r\n`)
        return
      }
      if (verb === 'STATUS') {
        const mb = findMailbox(textOf(argTokens[0]))
        if (!mb) {
          write(`${tag} NO Missing mailbox\r\n`)
          return
        }
        const items = argTokens[1] ?? []
        const flat = (Array.isArray(items) ? items : [items])
          .map(textOf)
          .map((s) => s.toUpperCase())
        const pairs = []
        for (let i = 0; i < flat.length; i++) {
          if (flat[i] === 'MESSAGES') pairs.push(`MESSAGES ${mb.messages.length}`)
          if (flat[i] === 'UIDNEXT') pairs.push(`UIDNEXT ${mb.uidNext}`)
          if (flat[i] === 'UIDVALIDITY') pairs.push(`UIDVALIDITY ${mb.uidValidity}`)
          if (flat[i] === 'UNSEEN')
            pairs.push(`UNSEEN ${mb.messages.filter((m) => !m.flags.has('\\Seen')).length}`)
          if (flat[i] === 'HIGHESTMODSEQ') pairs.push('HIGHESTMODSEQ 1')
        }
        write(`* STATUS ${q(mb.path)} (${pairs.join(' ')})\r\n${tag} OK STATUS completed\r\n`)
        return
      }
      if (verb === 'SELECT' || verb === 'EXAMINE') {
        const mb = findMailbox(textOf(argTokens[0]))
        if (!mb) {
          write(`${tag} NO No such mailbox\r\n`)
          return
        }
        selected = mb
        selectedReadOnly = verb === 'EXAMINE'
        write(
          `* ${mb.messages.length} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY ${mb.uidValidity}] UIDs valid\r\n* OK [UIDNEXT ${mb.uidNext}] Predicted next UID\r\n`
        )
        write(`${tag} OK [READ-${selectedReadOnly ? 'ONLY' : 'WRITE'}] ${verb} completed\r\n`)
        return
      }
      if (verb === 'CLOSE' || verb === 'UNSELECT') {
        selected = null
        write(`${tag} OK CLOSE completed\r\n`)
        return
      }
      if (verb === 'LOGOUT') {
        write(`* BYE Logging out\r\n${tag} OK LOGOUT completed\r\n`)
        socket.end()
        return
      }
      if (verb === 'APPEND') {
        if (imapDelayNextAppendMs > 0) {
          const delay = imapDelayNextAppendMs
          imapDelayNextAppendMs = 0
          await new Promise((resolve) => setTimeout(resolve, delay))
        }
        const boxName = textOf(argTokens[0])
        const mb = findMailbox(boxName) ?? createMailbox(boxName)
        const lit = literalBuffers[0] ?? Buffer.from('')
        const uid = mb.uidNext++
        const flags = []
        const tok1 = textOf(argTokens[1] ?? '')
        if (tok1.startsWith('(')) {
          for (const f of tok1.slice(1, -1).split(/\s+/)) if (f) flags.push(f)
        }
        const msg = makeMessage(lit, { uid, flags, internalDateMs: Date.now() })
        mb.messages.push(msg)
        write(
          `* ${mb.messages.length} EXISTS\r\n${tag} OK [APPENDUID ${mb.uidValidity} ${uid}] APPEND completed\r\n`
        )
        return
      }
      if (!selected) {
        write(`${tag} NO Select a mailbox first\r\n`)
        return
      }

      if (verb === 'UID SEARCH' || verb === 'SEARCH') {
        const ctx = { allMessages: selected.messages }
        const { predicate } = parseSearchCriteria(argTokens, 0, ctx)
        const uids = selected.messages.filter(predicate).map((m) => m.uid)
        write(
          `* SEARCH${uids.length ? ` ${uids.join(' ')}` : ''}\r\n${tag} OK SEARCH completed\r\n`
        )
        return
      }
      if (verb === 'FETCH' || verb === 'UID FETCH') {
        const seqSpec = textOf(argTokens[0])
        // Build spec string from remaining tokens including nested () for BODY[HEADER.FIELDS (...)]
        const specTokens = argTokens.slice(1)
        const specStr = specTokens.map((t) => (typeof t === 'string' ? t : `"${t.str}"`)).join(' ')
        const targetUids = expandSeqRange(seqSpec, selected.messages)
        const ordered = selected.messages.filter((m) => targetUids.has(m.uid))
        for (const m of ordered) {
          sendFetchFor(m, m.uid, specStr)
        }
        write(`${tag} OK FETCH completed\r\n`)
        return
      }
      if (verb === 'UID STORE' || verb === 'STORE') {
        const seqSpec = textOf(argTokens[0])
        const mode = textOf(argTokens[1]).toUpperCase()
        const flagTokens = argTokens.slice(2)
        const flagsToSet = []
        for (const t of flagTokens) {
          const raw = textOf(t).replace(/^\(|\)$/g, '')
          for (const f of raw.split(/\s+/)) if (f) flagsToSet.push(f)
        }
        const targetUids = expandSeqRange(seqSpec, selected.messages)
        for (const m of selected.messages) {
          if (!targetUids.has(m.uid)) continue
          for (const f of flagsToSet) {
            if (mode.startsWith('+')) m.flags.add(f)
            else if (mode.startsWith('-')) m.flags.delete(f)
            else {
              m.flags.clear()
              m.flags.add(f)
            }
          }
          write(`* ${m.uid} FETCH (UID ${m.uid} FLAGS (${[...m.flags].join(' ')}))\r\n`)
        }
        write(`${tag} OK STORE completed\r\n`)
        return
      }
      if (verb === 'UID MOVE' || verb === 'MOVE' || verb === 'UID COPY' || verb === 'COPY') {
        const seqSpec = textOf(argTokens[0])
        const destName = textOf(argTokens[1])
        const dest = findMailbox(destName)
        if (!dest) {
          write(`${tag} NO Destination mailbox not found\r\n`)
          return
        }
        const targetUids = [...expandSeqRange(seqSpec, selected.messages)]
        const srcUids = []
        const dstUids = []
        const remaining = []
        for (const m of selected.messages) {
          if (targetUids.includes(m.uid)) {
            const newUid = dest.uidNext++
            const clone = { ...m, uid: newUid, flags: new Set(m.flags) }
            dest.messages.push(clone)
            srcUids.push(m.uid)
            dstUids.push(newUid)
            if (!verb.endsWith('COPY')) {
              write(`* ${selected.messages.indexOf(m) + 1} EXPUNGE\r\n`)
            }
          }
          if (verb.endsWith('COPY') || !targetUids.includes(m.uid)) remaining.push(m)
        }
        if (!verb.endsWith('COPY')) {
          selected.messages = remaining
          stats.expunges += srcUids.length
        }
        write(
          `${tag} OK [COPYUID ${dest.uidValidity} ${srcUids.join(',')} ${dstUids.join(',')}] ${verb.endsWith('COPY') ? 'COPY' : 'MOVE'} completed\r\n`
        )
        return
      }
      if (verb === 'UID EXPUNGE' || verb === 'EXPUNGE') {
        const before = selected.messages.length
        selected.messages = selected.messages.filter((m) => !m.flags.has('\\Deleted'))
        stats.expunges += before - selected.messages.length
        write(`${tag} OK EXPUNGE completed\r\n`)
        return
      }
      write(`${tag} OK unsupported command ignored\r\n`)
    }

    socket.on('data', async (chunk) => {
      buf = Buffer.concat([buf, chunk])
      if (socket._processing) return
      socket._processing = true
      try {
        while (true) {
          const idx = buf.indexOf('\r\n')
          if (idx === -1) break
          let lineBuf = buf.slice(0, idx)
          let consumed = idx + 2
          // Handle synchronizing or non-sync literals {n} / {n+}
          const literals = []
          let match = /\{(\d+)\+?\}$/.exec(lineBuf.toString('utf8'))
          while (match) {
            const need = Number(match[1])
            if (buf.length < consumed + need) {
              // Need more bytes: if synchronizing literal (no '+'), send continuation
              if (!match[0].includes('+')) write('+ Ready for literal data\r\n')
              break
            }
            const lit = buf.slice(consumed, consumed + need)
            literals.push(lit)
            consumed += need
            const nextNl = buf.indexOf('\r\n', consumed)
            if (nextNl === -1) break
            lineBuf = Buffer.concat([lineBuf, lit, buf.slice(consumed, nextNl)])
            consumed = nextNl + 2
            match = /\{(\d+)\+?\}$/.exec(lineBuf.toString('utf8'))
          }
          // If literal was incomplete, wait for more data
          if (match && buf.length < consumed + Number(match[1])) break
          buf = buf.slice(consumed)
          await handleLine(lineBuf.toString('utf8'), literals)
        }
      } finally {
        socket._processing = false
      }
    })
    socket.on('error', () => {})
    write('* OK FakeMail IMAP4rev1 Service Ready\r\n')
  })

  await new Promise((resolve) => imapServer.listen(0, '127.0.0.1', resolve))
  await new Promise((resolve) => smtpServer.listen(0, '127.0.0.1', resolve))

  return {
    imapPort: imapServer.address().port,
    smtpPort: smtpServer.address().port,
    stats,
    accounts,
    registerAccount({ user, accountId, email, password }) {
      const u = user || email
      accounts.set(u, { accountId, email, password })
      mailboxesForUser(u)
      mailboxesForUser(email)
    },
    addMessage(
      user,
      path,
      {
        subject,
        from,
        fromName = 'Sender',
        to = [],
        body,
        flags = [],
        messageId,
        inReplyTo,
        attachments,
        daysAgo = 0
      }
    ) {
      const map = mailboxesForUser(user)
      const mb = createMailboxFor(map, path)
      const uid = mb.uidNext++
      const mid =
        messageId ??
        `<${path.replace(/\W/g, '')}-${uid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@fixture.test>`
      const toLine = to.map((addr) => (typeof addr === 'string' ? addr : addr.address)).join(', ')
      const fromLine = fromName ? `"${fromName}" <${from}>` : from
      const dateMs = Date.now() - daysAgo * 86_400_000 - uid * 1000
      const boundary = '----OpenMailTestBoundary42'
      const headers = [
        `From: ${fromLine}`,
        `To: ${toLine}`,
        `Subject: ${subject}`,
        `Message-ID: ${mid}`,
        `Date: ${new Date(dateMs).toUTCString()}`,
        ...(inReplyTo
          ? [
              `In-Reply-To: <${inReplyTo.replace(/^<|>$/g, '')}>`,
              `References: <${inReplyTo.replace(/^<|>$/g, '')}>`
            ]
          : []),
        'MIME-Version: 1.0'
      ]
      let raw
      if (attachments?.length) {
        headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`)
        const parts = [
          `--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${body}\r\n`
        ]
        for (const att of attachments) {
          parts.push(
            `--${boundary}\r\nContent-Type: ${att.mime || 'application/octet-stream'}; name="${att.filename}"\r\nContent-Disposition: attachment; filename="${att.filename}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(att.content).toString('base64')}\r\n`
          )
        }
        parts.push(`--${boundary}--\r\n`)
        raw = Buffer.from(`${headers.join('\r\n')}\r\n\r\n${parts.join('')}`, 'utf8')
      } else {
        headers.push('Content-Type: text/plain; charset=utf-8')
        raw = Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}\r\n`, 'utf8')
      }
      const flagsArr = [...flags]
      const msg = makeMessage(raw, { uid, flags: flagsArr, internalDateMs: dateMs })
      mb.messages.push(msg)
      return {
        uid,
        uidValidity: mb.uidValidity,
        messageId: mid,
        flags: flagsArr,
        folder: path.toUpperCase() === 'INBOX' ? 'inbox' : path
      }
    },
    removeServerMessage(user, path, uid) {
      const mb = findInMap(mailboxesForUser(user), path)
      if (!mb) return
      mb.messages = mb.messages.filter((m) => m.uid !== uid)
    },
    getServerFlags(user, path, uid) {
      const mb = findInMap(mailboxesForUser(user), path)
      return mb?.messages.find((m) => m.uid === uid)
        ? [...mb.messages.find((m) => m.uid === uid).flags]
        : null
    },
    setSmtpDropNextAfterData(value) {
      smtpDropNextAfterData = value
    },
    setImapDelayNextAppend(ms) {
      imapDelayNextAppendMs = ms
    },
    mailboxCount(user, path) {
      return findInMap(mailboxesForUser(user), path)?.messages.length ?? 0
    },
    async close() {
      for (const srv of [imapServer, smtpServer]) {
        srv.closeAllConnections?.()
        await new Promise((resolve) => srv.close(() => resolve()))
      }
    }
  }
}

function findInMap(map, path) {
  if (path.toUpperCase() === 'INBOX') return map.get('INBOX')
  for (const [k, mb] of map) if (k.toUpperCase() === path.toUpperCase()) return mb
  return null
}
