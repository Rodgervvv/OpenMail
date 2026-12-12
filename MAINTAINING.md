# Maintaining OpenMail

The standard process for day-to-day upkeep and releases. Contributor-facing
rules live in [CONTRIBUTING.md](./CONTRIBUTING.md); this file is for whoever
has push access.

## The two product lines

| Track | Path | Versioning | Release |
| --- | --- | --- | --- |
| Electron app (macOS + Windows) | `apps/desktop` | `apps/desktop/package.json` | `apps/desktop/release.sh` → GitHub release |
| Apple-native app (macOS, iOS later) | `apps/apple` | `apps/apple/Sources/...` (TBD) | not yet shipping |

The Electron app keeps supporting Windows. The Apple line is a separate
product that shares the same sync envelope (`OMSYNC1`) so the two can run
side by side and sync with each other.

## Branching and commits

- `main` is the only long-lived branch and always builds. No long-lived
  feature branches.
- Work lands through pull requests, including the maintainer's own changes, so
  CI runs before merge. Squash-merge keeps history readable; the PR title
  becomes the commit subject.
- Commit subjects are imperative and scoped to one change. For direct commits
  to `main` (docs, chores) the same rule applies.
- Releases are the only commits that touch `package.json`'s version, and they
  are created by `release.sh`.

## Versioning

Semantic versioning:

- **major** — breaking changes to stored data (SQLite schema without a
  migration), settings format, or IPC surface;
- **minor** — new features, new provider presets, UI additions;
- **patch** — fixes, copy changes, dependency updates.

## Routine checks before any merge

```bash
npm run lint
npm run typecheck
npm run build
```

For anything touching packaging, native modules, or the update flow, also run
`npm run dist` — it verifies Mac signatures and launches the packaged app.
CI (`.github/workflows/ci.yml`) runs lint, typecheck and build on every PR.

## Dependency updates

Dependabot opens grouped minor/patch PRs weekly for the app and monthly for the
site and Actions. Handling them:

1. Read the changelog for anything that touches Electron, `imapflow`,
   `mailparser`, `better-sqlite3`, or the AI SDK.
2. Run the checks above, then `npm run dist` for major/minor bumps of native
   modules or Electron (electron-builder rebuilds each module per target ABI).
3. Electron and `better-sqlite3` majors are ignored by Dependabot on purpose —
   upgrade them deliberately, one at a time, and test both Mac architectures
   and the Windows installer.

## Release process

Prerequisites, one time:

- `.signing/release.env` present (copy `.signing/release.env.example`), with
  the Developer ID `.p12`, notarization credentials and `GH_TOKEN`.
- `gh auth login`, if `GH_TOKEN` is not in the env file.

Then, from a clean `main`:

```bash
apps/desktop/release.sh 2.1.0
```

What it does:

1. Refuses to run off-`main`, with a dirty worktree, with an existing tag, or
   without signing credentials.
2. Bumps `apps/desktop/package.json` + `package-lock.json`, creates the release
   commit and the annotated `v<version>` tag, pushes both.
3. Builds through `scripts/build-all.mjs --publish`: macOS arm64 + x64
   `.dmg`/`.zip` (Developer ID signed and notarized when credentials exist),
   one universal Windows NSIS installer (x64 + ARM64), then verifies signatures
   and launches the packaged app.
4. Uploads every artifact plus `latest-mac.yml` / `latest.yml` to the GitHub
   release. Those manifests are what `electron-updater` polls.

Without signing credentials the same script still produces working installers
(ad-hoc Mac signature, unsigned Windows installer) — see the release notes
template in the release body for what users must do on first launch.

## After a release

- Check the GitHub release lists all five artifacts and both `.yml` manifests.
- Install the fresh `.dmg` on one machine and confirm Settings → About shows
  the new version and "Check for updates" reports up to date.
- If the site changed, confirm the Pages deployment finished green and the
  page's assets still load under `/OpenMail/`.

## Where things live

| Concern | File(s) |
| --- | --- |
| Packaging pipeline | `apps/desktop/scripts/build-all.mjs`, `apps/desktop/scripts/before-build.cjs` |
| electron-builder config | `apps/desktop/electron-builder.yml` |
| Signing / notarization | `.signing/release.env` (never committed), `apps/desktop/build/entitlements.mac.plist` |
| Update channel | `publish` block in `apps/desktop/electron-builder.yml`, `apps/desktop/dev-app-update.yml` |
| Auto-update logic | `apps/desktop/src/main/auto-updater.ts` |
| App identity / metadata | `apps/desktop/package.json` (`author`, `repository`), `build/zh-Hans.lproj/` |
| Icon pipeline | `apps/desktop/build/icon-src/icon.html` + `render.mjs` → `icon-1024.png`; sized PNGs (`sips`) → `makeico.mjs` packs `build/icon.ico`; `iconutil` packs `apps/desktop/build/icon.icns` |
| Landing page | `apps/site/` (deployed by `.github/workflows/site.yml`) |

## Data and migration policy

- Message cache: `cache.sqlite` in `userData`. Schema changes go through the
  additive `migrate()` in `apps/desktop/src/main/db.ts`; never destroy user tables.
- Settings: `settings.json` in `userData`, read tolerantly (unknown keys are
  ignored, missing keys fall back to defaults).
- Credentials: always `safeStorage`-encrypted; if the OS keychain is
  unavailable the app must refuse to save rather than fall back to plain text.

## When something breaks in the field

1. Ask for the log bundle (Settings → About → Export logs) and the version.
2. Reproduce with the agent control server (`agent/`, see CLAUDE.md) or with a
   local build of the reported version.
3. Fix on a branch, PR it through CI, release a patch version.
4. If the bug is in a shipped build, say so in the release notes — users on the
   previous version need to install the new build manually when the fix is in
   the updater itself.
