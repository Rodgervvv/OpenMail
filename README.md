# OpenMail

An open-source email client for macOS and Windows that connects to any IMAP account and uses AI to categorize every message the moment it arrives.

**[GitHub](https://github.com/Rodgervvv/OpenMail)** · **[Download](https://github.com/Rodgervvv/OpenMail/releases/latest)** — macOS (Apple Silicon + Intel) and Windows (x64 + ARM64)

## Highlights

- **AI categorization** — describe each category in plain English, an LLM tags every incoming message
- **Any IMAP account** — Gmail, iCloud, Fastmail, self-hosted; no OAuth apps, no API quotas
- **Bring your own model** — Anthropic, OpenAI or Google; paste an API key, swap anytime
- **Local-first** — messages and credentials live in a local SQLite database; API keys are encrypted with the OS keychain

## Stack

Electron + `electron-vite` + React 19 + TypeScript · shadcn/ui + Tailwind v4 · Biome · `imapflow` + `mailparser` · Vercel AI SDK.

## Development

```bash
npm install
npm run dev
```

Other scripts:

```bash
npm run lint         # Biome check
npm run typecheck    # tsc --noEmit
npm run build        # typecheck + electron-vite build
npm run dist         # installers for macOS (arm64 + x64) and Windows (x64 + arm64)
npm run dist:mac     # macOS only
npm run dist:win     # Windows only (cross-built from macOS)
```

Signed, notarized installers come from a Developer ID certificate and Apple
notarization credentials in `.signing/release.env` (template:
`.signing/release.env.example`). Without it `npm run dist` still builds every
installer, with ad-hoc Mac signatures and an unsigned Windows installer.

## Contributing

Bug reports and pull requests are welcome. Start with
[CONTRIBUTING.md](./CONTRIBUTING.md); maintainers follow
[MAINTAINING.md](./MAINTAINING.md). Security issues must be reported
privately — see [SECURITY.md](./SECURITY.md).

## License

MIT — see [LICENSE](./LICENSE). OpenMail is derived from the original
mail-samurai project by Nicolás López; that copyright notice is preserved as
the MIT license requires.
