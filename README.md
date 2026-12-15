<div align="right">

<strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>

</div>

<div align="center">

<img src="docs/assets/readme/icon-128.png" width="96" height="96" alt="OpenMail app icon">

<h1>OpenMail</h1>

<p><strong>An inbox that sorts itself—on your terms.</strong></p>

<p>OpenMail is an open-source desktop email client for macOS and Windows. Connect<br />
your existing IMAP accounts, optionally use your own AI model, and keep the<br />
cache on your computer.</p>

<p><a href="https://github.com/Rodgervvv/OpenMail/releases/latest"><img src="https://img.shields.io/github/v/release/Rodgervvv/OpenMail?style=flat-square&amp;label=release" alt="Latest release" /></a> <a href="https://github.com/Rodgervvv/OpenMail/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Rodgervvv/OpenMail/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI" /></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2f6feb?style=flat-square" alt="MIT License" /></a> <a href="#at-a-glance"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-2f6feb?style=flat-square" alt="macOS and Windows" /></a></p>

<p>
  <a href="https://github.com/Rodgervvv/OpenMail/releases/latest"><img src="https://img.shields.io/badge/Download-2f6feb?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="Download OpenMail"></a>
  <a href="https://rodgervvv.github.io/OpenMail/"><img src="https://img.shields.io/badge/Website-2f6feb?style=for-the-badge&amp;logo=safari&amp;logoColor=white" alt="OpenMail website"></a>
  <a href="https://github.com/Rodgervvv/OpenMail"><img src="https://img.shields.io/badge/Source-2f6feb?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="OpenMail source code"></a>
</p>

</div>

<div align="center">

<img src="docs/assets/readme/hero-en.png" width="860" alt="OpenMail interface preview with sample mail">
<p><sub>Interface preview with sample mail. Nothing shown here is from a real account.</sub></p>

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
| **Storage** | Local SQLite cache · system-encrypted credentials |
| **Sync** | Optional · folder, WebDAV or libSQL · mail bodies and secrets stay local |
| **Status** | Electron is the only released desktop client |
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

### First launch notes

These notes describe the current `v2.0.0` artifacts. Always follow the notes on
the release you download.

- **macOS:** the build is ad-hoc signed and not notarized. If macOS blocks the
  first launch, right-click the app and choose **Open**, or run:

  ```bash
  xattr -dr com.apple.quarantine /Applications/OpenMail.app
  ```

- **Windows:** the installer is not Authenticode-signed. If SmartScreen appears,
  choose **More info** → **Run anyway**.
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
4. **Sync decisions, not mail.** In **Settings → Sync → Cross-device sync**,
   optionally configure a folder, WebDAV or libSQL. Folder and WebDAV sync use a
   passphrase; categories, AI verdicts and preferences are the shared data.

## Privacy and boundaries

- Mail is fetched over IMAP and sent over SMTP. The SQLite cache is local working
  data, not a complete backup of your mailbox.
- Account passwords and AI keys are encrypted with Electron `safeStorage`; the
  renderer receives only typed APIs, never decrypted credentials.
- With AI enabled, task inputs — which can include subject and message content —
  go to the endpoint you configure. With AI disabled, OpenMail sends no AI
  requests.
- Cross-device sync shares categories, AI verdicts and a few preferences. Mail
  bodies, account passwords and AI keys are not part of the sync payload.
- Remote images can make network requests when you allow them to load.

Read the [security policy](SECURITY.md) for the reporting process and the full
data-flow summary. This README does not claim a zero-network or zero-telemetry
build.

## Build and contribute

OpenMail uses Node.js 20.19+ on the 20.x line, or Node.js 22.12+. Local macOS builds
and the Contacts add-on need Xcode Command Line Tools. The root `package.json`
delegates to the two apps; there is no root install step.

**Desktop development**

```bash
npm --prefix apps/desktop ci
npm run dev
```

**Common checks**

```bash
npm run contracts:check
npm --prefix apps/desktop run lint
npm run typecheck
```

The full setup, test, packaging and release runbook lives in
[CONTRIBUTING.md](CONTRIBUTING.md#setup-and-checks). `npm run dist` builds local
installers; it does not publish a release.

**Website**

```bash
npm --prefix apps/site ci
npm run site:dev
```

**Repository map**

| Path | What's there |
| --- | --- |
| [`apps/desktop/`](apps/desktop/) | Electron + React desktop client |
| [`apps/site/`](apps/site/) | Next.js site deployed to GitHub Pages |
| [`packages/contracts/`](packages/contracts/) | Strings, provider presets and the sync format |

## Community

- [Contributing](CONTRIBUTING.md) — setup, checks, packaging and releases.
- [Issues](https://github.com/Rodgervvv/OpenMail/issues) — bug reports and focused
  feature requests.
- [Discussions](https://github.com/Rodgervvv/OpenMail/discussions) — questions
  and open-ended ideas.
- [Security policy](SECURITY.md) — private vulnerability reporting.
- [Code of conduct](CODE_OF_CONDUCT.md) — how we work together.

If OpenMail helps, a star makes it easier for others to find it.

## License

OpenMail is released under the [MIT License](LICENSE). It is derived from
Nicolás López's mail-samurai; the original copyright notice is preserved in
[`LICENSE`](LICENSE).
