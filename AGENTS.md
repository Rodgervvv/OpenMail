# AGENTS.md

This repository keeps one agent guide per product line, not one per tool.

- **Electron desktop app (macOS + Windows):** [`apps/desktop/CLAUDE.md`](apps/desktop/CLAUDE.md)
- **Apple-native line (SwiftUI/AppKit):** [`apps/apple/README.md`](apps/apple/README.md)
- **Monorepo overview:** [`README.md`](README.md)
- **Maintenance process:** [`MAINTAINING.md`](MAINTAINING.md)

Rules that apply everywhere in this repo:

- Never run `npm run dev` from an agent; use the agent control server
  (`npm run agent:serve`, see the desktop guide).
- Never commit `.signing/` contents or any credential.
- The two lines share the `OMSYNC1` sync envelope — keep it byte-compatible.
