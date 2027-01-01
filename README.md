<div id="openmail"></div>

<div align="right">

<strong>English</strong> · <a href="docs/readme/README.zh-CN.md">简体中文</a>

</div>

<div align="center">

<img src="docs/assets/readme/icon-128.png" width="96" height="96" alt="OpenMail app icon">

<h1>OpenMail</h1>

<p><strong>An inbox that sorts itself—on your terms.</strong></p>

<p>OpenMail is an open-source desktop email client for macOS and Windows. Connect<br />
your existing IMAP accounts, optionally use your own AI model, and keep the<br />
cache on your computer.</p>

<p><a href="https://github.com/Rodgervvv/OpenMail/releases/latest"><img src="https://img.shields.io/github/v/release/Rodgervvv/OpenMail?style=flat-square&amp;label=release" alt="Latest release" /></a> <a href="https://github.com/Rodgervvv/OpenMail/releases"><img src="https://img.shields.io/github/downloads/Rodgervvv/OpenMail/total?style=flat-square&amp;label=downloads" alt="Downloads" /></a> <a href="https://github.com/Rodgervvv/OpenMail/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Rodgervvv/OpenMail/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI" /></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2f6feb?style=flat-square" alt="MIT License" /></a> <a href="#at-a-glance"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-2f6feb?style=flat-square" alt="macOS and Windows" /></a></p>

<p>
  <a href="https://github.com/Rodgervvv/OpenMail/releases/latest"><img src="https://img.shields.io/badge/Download-2f6feb?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="Download OpenMail"></a>
  <a href="https://openmail.rodger.top/en/"><img src="https://img.shields.io/badge/Website-2f6feb?style=for-the-badge&amp;logo=safari&amp;logoColor=white" alt="OpenMail website"></a>
  <a href="https://github.com/Rodgervvv/OpenMail"><img src="https://img.shields.io/badge/Source-2f6feb?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="OpenMail source code"></a>
</p>

</div>

<div align="center">

<img src="docs/assets/readme/hero-en.png" width="860" alt="OpenMail light-theme interface captured from the desktop app with sample mail">
<p><sub>Actual desktop interface in light mode, captured with sample mail. Nothing shown here is from a real account.</sub></p>

</div>

## Why OpenMail

Most inboxes ask you to choose between a hosted service, a fixed AI vendor and
sorting rules you cannot see. OpenMail takes a narrower approach: talk IMAP
directly to the mailbox you already have, cache mail locally, and let an AI
model you choose label messages according to instructions you write.

- **Categories you can put into words.** Give each category a name and a short,
  plain-English brief. OpenMail asks the model for a category, priority and
  needs-reply verdict for every new message.
- **Verification codes stay out of Important.** Sign-in and verification mail
  is kept separate from mail that actually needs a decision.
- **Smart boards you control.** Enable Important, To do or Verification codes
  from a dedicated settings page. Describe what you want, preview the complete
  board generated from your local inbox, then apply the rule when it looks right.
- **Bring your own agent.** The optional MCP service lets external agents such
  as Claude Code, Codex, Cursor or your own scripts read, organize and act on
  only the mailboxes you explicitly grant. It listens on loopback only, uses a
  separate token per client, asks for confirmation on sensitive reads and
  actions, and records undo steps for edits. See the
  [MCP service guide](docs/mcp-service.en.md).
- **Bring your own model.** Use Anthropic, Google or an OpenAI-compatible
  endpoint. The protocol, Base URL, model and key are yours to set, and the key
  is only saved after a live test succeeds.
- **Local-first by default.** Mail is cached in SQLite. Account passwords and AI
  keys are encrypted with the operating system's `safeStorage`. Optional
  device sync shares categories, AI verdicts and a few preferences — not the
  mail itself.

No OAuth app. No inbox hosted by this project. AI is optional.

### At a glance

| | |
| --- | --- |
| **Platforms** | macOS Apple Silicon / Intel · Windows x64 / ARM64 |
| **Mail** | IMAP + SMTP · 22 provider presets, plus a custom server |
| **AI** | Optional · Anthropic, Google, OpenAI-compatible |
| **Agents** | Optional MCP service · Streamable HTTP or stdio bridge · loopback only · per-client grants and approvals |
| **Storage** | Local SQLite cache · system-encrypted credentials |
| **Sync** | Optional · folder, Git, WebDAV or legacy libSQL · mail bodies and secrets stay local |
| **Status** | Electron desktop is the shipped client; iOS and Android `1.0.0` source previews are in-tree (not app-store releases) |
| **License** | MIT |

## Get OpenMail

Download the latest release from
[GitHub Releases](https://github.com/Rodgervvv/OpenMail/releases/latest). Pick
the installer for your platform:

| Platform | File | Notes |
| --- | --- | --- |
| macOS · Apple Silicon | `OpenMail-<version>-mac-arm64.dmg` | M-series Macs |
| macOS · Intel | `OpenMail-<version>-mac-x64.dmg` | Intel Macs |
| Windows · x64 + ARM64 | `OpenMail-<version>-win-setup.exe` | One installer; selects the right build |

The macOS `.zip` files are used by the updater. For a first install, choose the
`.dmg`. Windows chooses x64 or ARM64 during installation.

GitHub Releases currently serves the `v2.2.0` installers. The `main` branch
prepares desktop `3.0.0` with the MCP service; its installers are not attached
to a GitHub Release yet.

### First launch notes

These notes describe the current `v2.2.0` artifacts. Always follow the notes on
the release you download.

- **macOS:** the build is ad-hoc signed and not notarized. If macOS blocks the
  first launch, right-click the app and choose **Open**, or run:

  ```bash
  xattr -dr com.apple.quarantine /Applications/OpenMail.app
  ```
  Local `3.0.0` builds from `main` share this caveat.

- **Windows:** the v2.2.0 installer is unsigned. If SmartScreen warns, check
  the source and SHA-256 against the [release assets](https://github.com/Rodgervvv/OpenMail/releases/tag/v2.2.0)
  before proceeding.
- **Updates:** packaged builds check GitHub Releases. In-app installation
  depends on the build's signing state; the release notes explain the
  applicable path.

## First run

1. **Add a mailbox.** Open **Settings → Accounts → Add account**, choose a
   provider preset or enter custom IMAP details, and use an app password. OpenMail
   tests IMAP and SMTP before saving.
2. **Connect your AI, if you want it.** In **Settings → AI API**, choose the
   protocol, Base URL and model, then enter your key. The key is only saved after
   a live test passes.
3. **Write your categories.** In **Settings → Categories**, give each category a
   name and instructions in plain language, then choose what happens when a
   message matches. Verification mail is handled separately from Important.
4. **Configure smart boards.** In **Settings → Smart boards**, enable the boards
   you want, describe how mail should be organized, and choose **Generate and
   preview**. Previews use the local inbox cache. A rule takes effect only after
   you choose **Apply board**.
5. **Sync decisions, not mail.** In **Settings → Sync → Cross-device sync**,
   optionally configure a folder, Git, WebDAV or legacy libSQL. Folder, WebDAV
   and Git sync use a passphrase; categories, AI verdicts and preferences are
   the shared data.
6. **Connect your own AI agent, if you want one.** In **Settings → MCP
   Service**, turn on the loopback-only service, add a client and copy the
   generated prompt into Claude Code, Codex, Cursor or another MCP client.
   Approve the client in OpenMail before it can read mail; sensitive reads and
   actions wait in **Approvals**. See the
   [MCP service guide](docs/mcp-service.en.md).

## Privacy and boundaries

- Mail is fetched over IMAP and sent over SMTP. The SQLite cache is local working
  data, not a complete backup of your mailbox.
- Account passwords and AI keys are encrypted with Electron `safeStorage`; the
  renderer receives only typed APIs, never decrypted credentials.
- With AI enabled, task inputs — which can include subject and message content —
  go to the endpoint you configure. With AI disabled, OpenMail sends no AI
  requests.
- Generating a smart-board rule sends the board description, account display
  names and category names to your configured model. The full preview is built
  from the local cache.
- Cross-device sync shares categories, AI verdicts and a few preferences. Mail
  bodies, account passwords and AI keys are not part of the sync payload.
- Remote images can make network requests when you allow them to load.

### Security

Only the latest shipping Electron release for macOS and Windows receives
security fixes. This README does not claim a zero-network or zero-telemetry
build.

**Please do not open a public issue for a security problem.** Report it privately
through GitHub's
[Security Advisories](https://github.com/Rodgervvv/OpenMail/security/advisories/new)
form, or by email to the maintainer address in
[`apps/desktop/package.json`](apps/desktop/package.json) if that form is
unavailable. Include the app version and OS, the impact, and reproduction steps
or a proof of concept. You can expect an acknowledgement within a few days and
an assessment with a fix timeline after that. Please allow a reasonable window
to ship a fix before public disclosure.

Reports that matter most include credential or API-key exposure, IMAP/SMTP
handling bugs that leak messages or allow injection, arbitrary code execution
through crafted message content, and update-channel weaknesses. Issues that
require an already-compromised machine are out of scope.

## Build and contribute

OpenMail uses Node.js 20.19+ on the 20.x line, or Node.js 22.12+. Local macOS
builds and the Contacts add-on need Xcode Command Line Tools. The root
`package.json` delegates to the two apps; there is no root install step.

Open an issue before changes larger than a typo or a one-file fix. Keep one
logical change per pull request and describe the change, reason and verification.
Never include credentials, `.signing/` contents, private mail content or debug
leftovers. By contributing, you agree to release your changes under the MIT
license.

**Desktop development**

```bash
npm --prefix apps/desktop ci
npm run dev
```

Desktop `postinstall` rebuilds native dependencies for Electron. Follow Biome
for TypeScript and JavaScript; do not add ESLint or Prettier. Use IMAP with
app-specific passwords, never OAuth. AI provider, model and key are user
settings, and stored credentials must use Electron `safeStorage`.

**Full checks**

```bash
npm run contracts:check
npm --prefix apps/desktop run lint
npm run typecheck
npm --prefix apps/desktop run check:sync
npm --prefix apps/desktop run check:device-sync
npm --prefix apps/desktop run check:mail-protocol
npm --prefix apps/desktop run check:mail-ai
npm --prefix apps/desktop run check:updater
npm --prefix apps/desktop run check:release
npm --prefix apps/desktop run check:mcp
npm --prefix apps/desktop run check:mcp:ui
npm run build
```

On macOS with a full Electron dependency install,
`npm --prefix apps/desktop run agent:smoke` verifies an isolated profile, SQLite,
the preload bridge and shutdown. The desktop app is not exercised by the regular
CI job, and installers need separate platform testing.

**Mobile previews**

`apps/ios` is a SwiftUI iOS 17+ app; `apps/ios/project.yml` is the XcodeGen
source of truth. Build and run its tests with Xcode, or run `xcodebuild
-project apps/ios/OpenMail.xcodeproj -scheme OpenMail -destination
'generic/platform=iOS Simulator' build-for-testing` followed by
`test-without-building` on an installed simulator. `apps/android` is Kotlin /
Jetpack Compose (minSdk 26); run `./gradlew lintDebug testDebugUnitTest
assembleDebug` from `apps/android`. Both are `1.0.0` source previews: the iOS
app is unsigned and neither is distributed on an app store.

The root layout is not an npm workspace. Install each app from its own lockfile.
Shared UI strings live in
[`packages/contracts/i18n/messages.json`](packages/contracts/i18n/messages.json),
provider presets in [`packages/contracts/providers.json`](packages/contracts/providers.json),
and the device-sync format in
[`packages/contracts/sync/omsync1.md`](packages/contracts/sync/omsync1.md).
After editing a contract, run `npm run contracts:generate` and
`npm run contracts:check`; commit the regenerated Electron files with the source
change. Keep the `OMSYNC1` version-1 envelope byte-compatible.

`npm run dist` builds local macOS and Windows artifacts and does not publish
them. On Windows hosts, it also checks Authenticode signatures for the installer,
executables, DLLs and native modules. Release-mode Windows builds require a configured
code-signing certificate. See [`docs/plans/windows-installer.md`](docs/plans/windows-installer.md)
for the signing and on-device validation checklist. `dist:mac` and `dist:win`
select one platform. Packaging changes still need testing on their target systems.

**Website**

English site and only product release site: <https://openmail.rodger.top/en/>
Chinese site: <https://openmail.rodger.top/>

```bash
npm --prefix apps/site ci
npm run site:dev
NEXT_TELEMETRY_DISABLED=1 npm run site:build
./apps/site/deploy.sh
```

`apps/site` exports static files. The browser reads the latest public GitHub
Release and updates every displayed version automatically; if that request
fails, the site shows a localized “Latest” label rather than a stale version.
`deploy.sh` builds the root-path site and atomically switches
`/opt/openmail/current` on the personal server. GitHub Pages is not a
deployment target.

**Repository map**

| Path | What's there |
| --- | --- |
| [`apps/desktop/`](apps/desktop/) | Electron + React desktop client |
| [`apps/site/`](apps/site/) | Next.js product release site, served only at openmail.rodger.top |
| [`packages/contracts/`](packages/contracts/) | Strings, provider presets and the sync format |

## Community

- [Issues](https://github.com/Rodgervvv/OpenMail/issues) — bug reports and focused
  feature requests.
- [Discussions](https://github.com/Rodgervvv/OpenMail/discussions) — questions
  and open-ended ideas.

Participants are expected to treat each other with respect regardless of
experience, background, identity or language. Critique code and ideas rather
than people, keep discussion on topic, and do not publish anyone's private
information or credentials. Harassment, personal attacks and sustained
disruption are not acceptable. Maintainers may edit or remove comments, close
threads and block accounts; reports can go to the maintainer address in
[`apps/desktop/package.json`](apps/desktop/package.json) or through GitHub's
private reporting tools.

If OpenMail helps, a star makes it easier for others to find it.

## License

OpenMail is released under the [MIT License](LICENSE). It is derived from
Nicolás López's mail-samurai; the original copyright notice is preserved in
[`LICENSE`](LICENSE).
