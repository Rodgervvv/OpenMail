# apps/apple — the Apple-native line

A working SwiftUI/AppKit mail client for macOS. Separate from the Electron app
in `apps/desktop` so it can use real system frameworks without carrying the
web stack.

## What works today

- **IMAP sync** over TLS: connect, select INBOX, incremental UID search/fetch,
  flags, bodies loaded on open. Written in `Sources/OpenMailApple/IMAP/`.
- **MIME**: header unfolding, RFC 2047 encoded subjects (Chinese and others),
  address lists, multipart bodies, quoted-printable/base64.
- **Local storage**: SQLite with accounts, categories, messages, sync state,
  preferences, AI usage. Secrets in the login keychain.
- **Reading**: three-pane window, message list with unread/flag state and
  decoded snippets, HTML reader (remote images blocked by default), animated
  selection.
- **Composing**: SMTP over implicit TLS with AUTH PLAIN, reply/forward
  prefill, RFC-correct encoded subjects, ⌘↩ to send.
- **Categories & AI**: describe a category in plain language; a configured
  provider tags incoming mail and writes one-line summaries. OpenAI-compatible,
  Anthropic and Google all work — nothing is hardcoded.
- **Settings**: accounts with provider presets and a connection test,
  categories, AI provider, sync interval.
- **Migration**: can read credentials the Electron build encrypted with
  `safeStorage` (see `Docs/P0-verification.md`).

## Not yet

- iOS/iPadOS target.
- Exchange/EWS, CalDAV, threaded conversations, signatures.
- Device sync on the `OMSYNC1` envelope (placeholder in `OpenMailAppleSync`).
- Developer ID signing and notarization.

## Build and install

```bash
./build-app.sh            # release build, ad-hoc sign, install to /Applications
./build-app.sh --no-install
```

Or from the repo root: `npm run apple:build` / `npm run apple:test`.

The installer replaces `/Applications/OpenMail.app`. Note the bundle id is
`com.rodgervvv.openmail.native`, separate from the Electron build
(`com.rodgervvv.openmail`), so their data directories do not collide.

## Test

```bash
swift test
```

`Tools/mock-imap.mjs` is a small in-memory IMAP server (plain TCP, port 1993).
Start it with `node Tools/mock-imap.mjs` and the integration test exercises the
real client against it; without it that test skips.

## Layout

```
Sources/OpenMailApple/        domain, storage, IMAP, SMTP, AI, migration
Sources/OpenMailAppleSync/    sync port (OMSYNC1-compatible placeholder)
Sources/OpenMailAppleUI/      SwiftUI views and the app model
Sources/OpenMailApp/          @main entry, menus
Resources/AppIcon.icns
Tools/mock-imap.mjs
Docs/P0-verification.md
```

## Rules that carry over

- Never hardcode an AI provider.
- Credentials always in the Keychain, never in a file.
- No OAuth/Google-Cloud integration; IMAP with app-specific passwords.
