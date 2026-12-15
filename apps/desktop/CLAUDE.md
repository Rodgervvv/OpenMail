# OpenMail — Electron desktop guide

Read the [shared rules](../../CLAUDE.md) first. Electron is the shipping
desktop client for macOS and Windows. No other desktop client is supported or
released. See the [contributor guide](../../CONTRIBUTING.md) for setup, checks,
[packaging](../../CONTRIBUTING.md#desktop-packaging), and
[releases](../../CONTRIBUTING.md#publishing-a-release).
The current runtime checks and acceptance gaps are tracked in the
[Electron backlog](../../AGENTS.md#electron-backlog).

## Architecture and conventions

- `src/main/` owns IMAP (`imapflow` + `mailparser`), SMTP (`nodemailer`), AI
  (Vercel AI SDK), `better-sqlite3`, and device sync (folder, WebDAV, or legacy
  libSQL). Keep IPC handlers thin and put business logic in focused main modules.
- Verification-code mail must never count as Important. Enforce that at model
  normalization, message storage, legacy migration, device overlays, and manual
  priority writes; ordinary high-priority mail must remain unaffected.
- `src/preload/` exposes the typed `api` bridge. The React 19 renderer in
  `src/renderer/` must not import Node or Electron APIs directly.
- `src/shared/` holds shared types, generated providers, and i18n. Edit the
  [shared contracts](../../CONTRIBUTING.md#shared-contracts) rather than generated files.
- Keep `better-sqlite3` and other native dependencies externalized via
  `externalizeDepsPlugin()` and rebuilt for Electron by `postinstall`. The
  Objective-C++ Contacts bridge in `native/mac-contacts-native/` is macOS-only.
- Keep the default poll interval at **5 minutes** and configurable.
- Use additive, forward-only migrations in `src/main/db.ts` for `cache.sqlite`.
  Keep `settings.json` tolerant of missing or unknown keys. Refuse to save
  credentials if OS-backed `safeStorage` is unavailable; never fall back to plain text.
- The renderer uses Tailwind v4, shadcn/ui (New York), and lucide-react. Use
  `npx shadcn@latest add …` to add elements; do not hand-edit generated components
  in `src/renderer/src/components/ui/`. Both `@/*` and `@renderer/*` map to
  `src/renderer/src/*`.
- Prefer editing existing files. Do not add features, abstractions, or error
  handling beyond the task, or new Markdown files unless asked.

## Agent control server

**Agents never start or stop `npm run dev`.** It is the human's HMR and
DevTools session. Use the control server only for tasks involving the running
app, not ordinary edits or static checks.

From `apps/desktop`, first run `node agent/cli.mjs status`. Reuse an existing
session only if it is the intended instance. Otherwise, if the port is free,
start `npm run agent:serve` as a background job. It builds the app and launches
one persistent Electron instance via Playwright. Wait for the ready message and
confirm `status` responds. The server binds `127.0.0.1:9555` by default; set the
same `AGENT_PORT` for server and CLI to use a different port. Each server
process creates a fresh temporary profile and its own diagnostics. `status`
returns the exact `session`, `userData`, `shots`, and `logs` paths. Do not reset
another session's profile or stop a process you did not launch.

All commands use `node agent/cli.mjs <command> [args]`:

| Task | Commands |
| --- | --- |
| Inspect | `status`, `shot [name]`, `html`, `text <selector>`, `logs [n]` (default 50) |
| Interact | `click <selector>`, `fill <selector> <value...>`, `press <key> [selector]`, `wait <selector>` |
| Debug | `eval <js...>`, `reload` |
| Stop | `quit` for the session you own, when the user is done with it |

Use Playwright selectors (CSS, `text=…`, `:has-text(…)`, or `role=…`). The CLI
drives the first window. `shot` prints an absolute path in the current session;
renderer console, page errors, and main stdout/stderr go to the session's log
file, whose path `status` returns. `eval` runs in the renderer and needs an
explicit `return` to emit a value. DOM mutations persist until `reload`; reload
before reporting behavior verified without them.

There is no file watcher. After renderer changes, run `npx electron-vite build`
then `node agent/cli.mjs reload`; for main-process changes, restart the owned
instance to load the new build.
