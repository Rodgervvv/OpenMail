# OpenMail

An open-source macOS email client that connects to any IMAP account and uses AI to categorize every message the moment it arrives.

**[GitHub](https://github.com/Rodgervvv/OpenMail)** · **[Download for macOS](https://github.com/Rodgervvv/OpenMail/releases/latest)**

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
npm run build        # electron-vite build
npm run dist         # installers for macOS (arm64 + x64) and Windows (x64 + arm64)
npm run build:mac    # quick unsigned .dmg
```

## License

MIT — see [LICENSE](./LICENSE).
