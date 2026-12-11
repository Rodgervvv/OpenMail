# AGENTS.md

This repository keeps one agent guide. **See [CLAUDE.md](./CLAUDE.md)** for the
stack, layout, conventions, scripts, packaging, release process, and how an
agent drives the running app through the control server in `agent/`.

That file is read automatically by Claude Code and applies equally to any other
coding agent. Do not maintain a second copy here: two guides drift apart, and
this file previously carried stale claims (features marked "planned" that had
shipped months earlier, packaging notes describing the pre-2.0 pipeline).

Quick pointers:

- Commands: `npm run dev` (human), `npm run dist` (all installers), `npm run lint`, `npm run typecheck`.
- Never run `npm run dev` from an agent; use the agent control server (`npm run agent:serve`).
- Never commit `.signing/` contents or any credential.
