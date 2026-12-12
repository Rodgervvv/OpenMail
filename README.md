# OpenMail monorepo

OpenMail ships on two tracks from one repository.

| Path | What it is | Status |
| --- | --- | --- |
| `apps/desktop/` | Electron + React app for macOS **and Windows** | shipping, actively maintained |
| `apps/site/` | Next.js landing page, deployed to GitHub Pages | shipping |
| `apps/apple/` | Swift native app for the **Apple ecosystem** (macOS now, iOS/iPadOS planned) | in development |

The Windows build continues; it is not being retired. The Apple line is
separate so the two platforms can diverge in UI and system integration without
dragging each other along.

## Why two lines

The Electron app gives one codebase on two platforms, which is why it exists.
The Apple line trades that for native SwiftUI/AppKit: real menus, Quick Look,
App Intents, Share sheets, notifications, Handoff — things an Electron shell
cannot produce convincingly. Keeping them in one repo shares the domain
knowledge (protocols, AI prompts, sync format) while letting each be built the
right way.

**Constraint that binds them:** the device-sync envelope (`OMSYNC1`, see
`apps/desktop/src/main/device-sync/`) stays byte-compatible, so a Mac on the
native build keeps syncing with a desktop still on the Electron build.

## Layout

```
apps/
  desktop/            Electron app
    src/main/         Main process (IMAP, SQLite, AI, sync)
    src/preload/      Context bridge
    src/renderer/     React UI
    src/shared/       Shared types + i18n
    native/           mac-contacts-native (Objective-C++ Contacts bridge)
    agent/            Playwright-driven control server
    scripts/          build-all.mjs, before-build.cjs
    build/            icons, entitlements, localized InfoPlist strings
  site/               Next.js landing page
  apple/              Swift package (macOS + iOS)
    Sources/OpenMailApple/       Migration, domain core
    Sources/OpenMailAppleSync/   Sync transport port (envelope-compatible)
    Tests/                       XCTest
    Docs/                        design + verification notes
.github/workflows/    CI (desktop checks, site build, swift build/test)
.signing/             release credentials (git-ignored; template committed)
```

## Common commands

From the repository root:

```bash
npm run dev          # Electron dev server
npm run dist         # macOS + Windows installers (apps/desktop)
npm run lint         # Biome over the desktop app
npm run typecheck    # tsc, both projects
npm run site:dev     # landing page dev server
npm run apple:build  # swift build
npm run apple:test   # swift test
```

The detailed app docs live in [`apps/desktop/CLAUDE.md`](apps/desktop/CLAUDE.md);
the Apple line has its own [`apps/apple/README.md`](apps/apple/README.md).
