# Security Policy

## Supported versions

Only the latest release receives security fixes. OpenMail ships as a signed
(or, currently, ad-hoc signed) desktop build; there is no server component.

| Version | Supported |
| ------- | --------- |
| 2.x     | ✅        |
| < 2.0   | ❌        |

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately through GitHub's
[Security Advisories](https://github.com/Rodgervvv/OpenMail/security/advisories/new)
form, or by email to the address in `package.json` if that form is unavailable.

Include, as far as you can:

- the OpenMail version (Settings → About) and your OS;
- a description of the issue and the impact you believe it has;
- reproduction steps, or a proof of concept.

You can expect an acknowledgement within a few days, and an assessment with a
fix timeline after that. Please give us a reasonable window to ship a fix
before disclosing publicly.

## Scope

Reports that matter most:

- credential or API-key exposure (on disk, in logs, or over IPC);
- IMAP/SMTP handling bugs that leak messages or allow injection;
- arbitrary code execution through a crafted message or attachment;
- update-channel weaknesses (the app updates from GitHub Releases and verifies
  the downloaded artifact checksum).

Not in scope: issues that require an already-compromised machine, or
vulnerabilities in third-party providers' IMAP servers.

## How the app handles secrets

- Account passwords are encrypted with Electron `safeStorage` (the OS keychain)
  before being written to disk.
- AI API keys live in the same encrypted settings store.
- Nothing is sent to a third party except the configured AI provider (only the
  message excerpts needed for categorization, summaries, or drafts) and, if
  enabled, the user's own libSQL sync endpoint.
