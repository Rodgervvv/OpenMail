// A tiny IMAP server for verifying the native client end to end.
// Plain TCP so tests never need a trusted certificate: it serves one INBOX
// from memory. Not a production server.
//
//   node Tools/mock-imap.mjs            # listens on 127.0.0.1:1993
//
// Login: any user, password "test".

import net from 'node:net'

const PORT = Number(process.env.PORT || 1993)

const MESSAGES = [
  {
    uid: 1,
    internaldate: '12-Dec-2026 09:15:00 +0800',
    flags: '\\Seen',
    from: 'Nicolás López <nicolas@example.com>',
    to: 'Rodger <rodger@example.com>',
    subject: 'Welcome to OpenMail',
    date: 'Fri, 12 Dec 2026 09:15:00 +0800',
    body: 'Hello,\r\n\r\nThis is the first message the native client should show.\r\n\r\n— OpenMail'
  },
  {
    uid: 2,
    internaldate: '12-Dec-2026 11:40:00 +0800',
    flags: '',
    from: 'GitHub <notifications@github.com>',
    to: 'Rodger <rodger@example.com>',
    subject: '=?UTF-8?B?5L2g55qE5LuT5bqT5pyJ5paw55qE5o+Q5Lqk?=',
    date: 'Fri, 12 Dec 2026 11:40:00 +0800',
    body: 'A new pull request was opened.\r\n\r\nhttps://github.com/example/repo/pull/1'
  }
]

function messageSource(m) {
  return Buffer.from(
    `Message-ID: <mock-${m.uid}@openmail.local>\r\n` +
    `From: ${m.from}\r\n` +
    `To: ${m.to}\r\n` +
    `Subject: ${m.subject}\r\n` +
    `Date: ${m.date}\r\n` +
    `MIME-Version: 1.0\r\n` +
    `Content-Type: text/plain; charset=utf-8\r\n` +
    `Content-Transfer-Encoding: 8bit\r\n` +
    `\r\n${m.body}\r\n`
  )
}

function headerSource(m) {
  return Buffer.from(
    `Message-ID: <mock-${m.uid}@openmail.local>\r\n` +
    `From: ${m.from}\r\n` +
    `To: ${m.to}\r\n` +
    `Subject: ${m.subject}\r\n` +
    `Date: ${m.date}\r\n` +
    `MIME-Version: 1.0\r\n` +
    `Content-Type: text/plain; charset=utf-8\r\n` +
    `\r\n`
  )
}

let nextSession = 1

const server = net.createServer((socket) => {
  const sessionId = nextSession++
  console.log(`[mock-imap] session ${sessionId} connected`)
  socket.on('error', (error) => {
    console.log(`[mock-imap] session ${sessionId} socket error: ${error.code || error.message}`)
  })
  let authenticated = false
  let selected = false

  socket.write('* OK [CAPABILITY IMAP4rev1] OpenMail mock IMAP ready\r\n')

  let buffer = ''
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    // Commands arrive one line at a time; literals are not needed by this client.
    while (true) {
      const newline = buffer.indexOf('\r\n')
      if (newline === -1) break
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 2)
      handle(line)
    }
  })

  function handle(line) {
    console.log(`[mock-imap] s${sessionId} <- ${line}`)
    const parts = line.match(/^(\S+)\s+(\S+)(?:\s+(.*))?$/s)
    if (!parts) { socket.write(`${line.split(' ')[0]} BAD malformed\r\n`); return }
    const [, tag, command, rest = ''] = parts
    const verb = command.toUpperCase()

    if (verb === 'CAPABILITY') {
      socket.write('* CAPABILITY IMAP4rev1\r\n')
      socket.write(`${tag} OK CAPABILITY completed\r\n`)
      return
    }
    if (verb === 'LOGIN') {
      authenticated = true
      socket.write(`${tag} OK LOGIN completed\r\n`)
      return
    }
    if (verb === 'SELECT' || verb === 'EXAMINE') {
      if (!authenticated) { socket.write(`${tag} NO not authenticated\r\n`); return }
      selected = true
      socket.write(`* ${MESSAGES.length} EXISTS\r\n`)
      socket.write('* OK [UIDVALIDITY 42] UIDs valid\r\n')
      socket.write('* OK [UIDNEXT 3] Predicted next UID\r\n')
      socket.write(`* FLAGS (\\Seen \\Flagged \\Deleted)\r\n`)
      socket.write(`${tag} OK [READ-WRITE] SELECT completed\r\n`)
      return
    }
    if (verb === 'UID' && rest.toUpperCase().startsWith('SEARCH')) {
      const uids = MESSAGES.map((m) => m.uid).join(' ')
      socket.write(`* SEARCH ${uids}\r\n`)
      socket.write(`${tag} OK SEARCH completed\r\n`)
      return
    }
    if (verb === 'UID' && rest.toUpperCase().startsWith('FETCH')) {
      const [, fetchArgs] = rest.split(/\s+(?=\()/) // "1,2" and "(UID FLAGS ...)"
      const setText = rest.slice('FETCH '.length).split(' ')[0]
      const uids = setText.split(',').map(Number)
      const wantsBody = rest.includes('BODY.PEEK[]') || rest.includes('BODY[]')
      const wantsHeader = rest.includes('BODY.PEEK[HEADER]') || rest.includes('BODY[HEADER]')

      for (const m of MESSAGES) {
        if (!uids.includes(m.uid)) continue
        const literal = wantsBody ? messageSource(m) : headerSource(m)
        const itemName = wantsBody ? 'BODY[]' : 'BODY[HEADER]'
        socket.write(`* ${uids.indexOf(m.uid) + 1} FETCH (UID ${m.uid} FLAGS (${m.flags}) INTERNALDATE "${m.internaldate}" ${itemName} {${literal.length}}\r\n`)
        socket.write(literal)
        socket.write(')\r\n')
      }
      socket.write(`${tag} OK FETCH completed\r\n`)
      return
    }
    if (verb === 'UID' && rest.toUpperCase().startsWith('STORE')) {
      socket.write(`${tag} OK STORE completed\r\n`)
      return
    }
    if (verb === 'LOGOUT') {
      socket.write('* BYE logging out\r\n')
      socket.write(`${tag} OK LOGOUT completed\r\n`)
      socket.end()
      return
    }
    socket.write(`${tag} OK ${verb} completed\r\n`)
  }
})

server.on('error', (error) => {
  console.log(`[mock-imap] server error: ${error.message}`)
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-imap] ready on tcp://127.0.0.1:${PORT} (login: any user / password "test")`)
})
