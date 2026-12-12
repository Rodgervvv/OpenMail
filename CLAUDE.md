# OpenMail — monorepo agent guide

Two product lines live here. Read the one you are working in.

| Working in | Guide |
| --- | --- |
| `apps/desktop/` — Electron app (macOS + Windows) | [`apps/desktop/CLAUDE.md`](apps/desktop/CLAUDE.md) |
| `apps/apple/` — Swift native app (macOS, iOS later) | [`apps/apple/README.md`](apps/apple/README.md) |
| `apps/site/` — Next.js landing page | [`apps/site/`](apps/site) (standard Next.js) |

Shared rules for every line:

- **Never** introduce ESLint or Prettier. Biome is the only linter/formatter
  (applies to TS/JS; Swift uses `swift-format` conventions).
- **Never** add OAuth / Google-Cloud-app integrations. IMAP with app-specific
  passwords.
- **Never** hardcode an AI provider. Provider + model + key are user settings.
- Credentials are encrypted at rest: `safeStorage` in Electron, the Keychain in
  the Apple line. Never persist a secret in plain text.
- The two apps share the `OMSYNC1` sync envelope — keep it byte-compatible.
- Never commit `.signing/` contents or any credential.

Packaging and release steps: [`MAINTAINING.md`](MAINTAINING.md).
