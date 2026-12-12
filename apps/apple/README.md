# apps/apple — the Apple-native line

Swift app for macOS (now) and iOS/iPadOS (planned). Separate from the Electron
app in `apps/desktop` so it can use real AppKit/SwiftUI without carrying the
web stack.

## Status

P0 — skeleton plus the migration spike. Nothing user-facing ships from here
yet; the Electron app is still the shipping product.

What exists:

- `Sources/OpenMailApple/Migration/SafeStorageDecryptor.swift` — reads
  credentials written by the Electron build (keychain + Chromium `v10`),
  verified in `Docs/P0-verification.md`.
- `Sources/OpenMailAppleSync/` — placeholder for the device-sync port; must
  stay `OMSYNC1`-compatible with `apps/desktop/src/main/device-sync/`.
- Tests covering the decryptor.

## Build

```bash
swift build          # from this directory
swift test           # keychain-dependent tests skip on machines without Electron data
```

Or from the repo root: `npm run apple:build` / `npm run apple:test`.

## Plan

The full native rewrite plan (framework choices, feature-by-feature mapping,
phases P0–P6, risks) lives in the design discussion; the verified risk
assessment is in [`Docs/P0-verification.md`](Docs/P0-verification.md). Key
decisions already made:

- SwiftUI + AppKit for UI, GRDB for storage, mailcore2 (or an equivalent
  ObjC++ bridge) for IMAP/SMTP/MIME.
- Keychain for secrets; No self-rolled crypto beyond the sync envelope.
- Foundation Models where available, with the configurable remote provider kept
  as the fallback — the project still never hardcodes an AI vendor.
- iCloud/CloudKit as the Apple-ecosystem sync default; the existing WebDAV /
  local-folder transports stay as cross-device options.

## Rules that carry over

The Electron app's conventions still apply here in spirit:

- Never hardcode an AI provider.
- Credentials always encrypted at rest (Keychain here).
- No OAuth/Google-Cloud integration; IMAP with app-specific passwords.
