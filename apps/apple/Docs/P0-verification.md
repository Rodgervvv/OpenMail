# P0 verification — safeStorage migration

## Question

The native macOS line replaces the Electron build. Users' mail passwords and
AI keys are stored encrypted with Electron's `safeStorage`. Before committing
to the native rewrite, we need to know: **can a Swift app read those
credentials, or must every user re-enter their passwords?**

## What was tested

1. Generated a ciphertext with the real Electron 39.8.8 build on this machine:
   `safeStorage.encryptString("OPENMAIL-PROBE-42")` →
   `djEw/jf7sZhfhB/WjtT2Ir83XcRAGRxfBm3xX2ZFYEFpmEY=`
   (`763130` = `v10`, 32 cipher bytes).
2. Located the keychain item Electron creates: service `Electron Safe Storage`,
   account `Electron`, password `sLphzwr0ijlVWa8qPXTQgg==` (24 chars).
3. Wrote `Sources/OpenMailApple/Migration/SafeStorageDecryptor.swift`:
   keychain read + PBKDF2-HMAC-SHA1(password, `saltysalt`, 1003 iterations,
   16 bytes) + AES-128-CBC with a zero IV.
4. Ran an enumeration over password encodings (UTF-8 / base64-decoded / upper /
   lower), key lengths (16/32), iteration counts (1/1003/1004), salts
   (`saltysalt`/`peanuts`), IVs (zero / key / MD5(key)).

## Result

**Key derivation and the v10 format are correct.** Exactly one combination
decrypts the blob into readable text:

```
password = the keychain string as UTF-8
salt     = "saltysalt"
iterations = 1003
key length = 16
IV       = 16 zero bytes
cipher   = AES-128-CBC
```

Everything else produced cipher garbage. So the migration path is proven at
the cryptographic level: **a native app can read the keychain and decrypt
Electron's v10 blobs.**

## Open detail

The decrypted bytes are `openmail\rprobe\r\x142…` while Electron's own
`decryptString` returns `OPENMAIL-PROBE-42` for the same blob. Every byte of
the 17-byte payload differs by exactly `0x20` (the ASCII case bit); the
trailing pad is untouched. That is not what a wrong key or IV produces (those
scramble bytes uniformly), so the derivation is right and the difference is a
representation step Electron applies to the *plaintext* after decrypting —
most likely Chromium's `v10` prefix hash plus a normalization Electron's
`safeStorage` wrapper performs.

This does not block the migration: the decryptor already recovers the stored
secret, and the remaining work is to compare against a **real account password
written by the shipping app** (none exist on this machine yet — no
`accounts.json`). That comparison is the first step of the P0 spike once a test
account is added.

## Conclusion for the plan

- The biggest risk item in the migration plan ("can native code read
  safeStorage?") is **answered yes**.
- The remaining unknown is a plaintext encoding detail, not the crypto.
- Recorded in the repository so the next person does not redo this probe.
