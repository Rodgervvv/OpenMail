# OMSYNC1 snapshot format

Version 1 is the cross-device sync envelope shared by the desktop and Apple
lines. The desktop implementation lives in
`apps/desktop/src/main/device-sync/crypto.ts`; the Apple implementation is
still pending and must be validated against `sync/vectors.json` before it ships.

A change that breaks any rule below needs a new magic string (and therefore a
new format version). Do not silently change the flags or the KDF parameters.

## Envelope

```
offset  size  field
0       7     magic "OMSYNC1" (ASCII)
7       1     flags
8       16    salt                      ┐
24      12    iv                        │ only when flags bit 0 is set
36      16    GCM authentication tag    ┘
52      ...   ciphertext or plaintext payload
```

The encrypted header is present exactly when bit 0 of `flags` is set. There is
no padding or length field; the payload runs to the end of the snapshot.

## Flags

| bit | mask | meaning |
| --- | ---- | ------- |
| 0 | `0x01` | payload is AES-256-GCM encrypted |
| 1 | `0x02` | payload is gzip-compressed |
| 2–7 | | reserved; writers must set 0, readers ignore them |

The normal snapshot produced with a passphrase has `flags = 0x03`.
Unencrypted snapshots have bit 0 clear; they are a legacy path for setups
without a passphrase.

## Key derivation

- Algorithm: scrypt (RFC 7914)
- Input: the passphrase as UTF-8, used verbatim (no normalization)
- Salt: the 16 bytes from the envelope
- Parameters: `N = 16384`, `r = 8`, `p = 1`
- Output length: 32 bytes (AES-256 key)

`N = 16384, r = 8` needs roughly 16 MiB of memory per derivation. Implementations
must set the scrypt memory limit high enough; some libraries default lower.

## Encryption

- AES-256-GCM with the 32-byte scrypt key and the 12-byte `iv` from the envelope.
- No additional authenticated data (AAD).
- The 16-byte authentication tag is stored before the ciphertext, as shown
  above, not appended after it.
- Generate a fresh random salt and IV for every snapshot. Never reuse an IV
  with the same passphrase-derived key.
- Decryption must verify the tag before using any plaintext.

## Payload

- Plaintext is a UTF-8 JSON document of the sync schema.
- If flag bit 1 is set, the payload (ciphertext is compressed before
  encryption) is a gzip stream (RFC 1952).
- gzip output is not canonical: two implementations may produce different
  bytes for the same JSON. Compatibility only requires that the other line can
  decompress the stream and read the same UTF-8 text.

## Decryption algorithm

1. Reject the snapshot if it is shorter than 8 bytes or the first 7 bytes are
   not `OMSYNC1`. This is a **format error**.
2. Read `flags`.
3. If bit 0 is set:
   - Require a passphrase; without one this is a format/configuration error.
   - Require at least 52 payload bytes after the header (`salt + iv + tag` plus
     at least one ciphertext byte); otherwise format error.
   - Split salt, IV and tag at the offsets above.
   - Derive the key, decrypt and verify the tag. A tag failure is an
     **authentication error** (almost always a different passphrase), not a
     format error.
4. Otherwise the payload starts at offset 8 and has no integrity protection.
5. If bit 1 is set, gunzip the payload.
6. Decode UTF-8 and parse the JSON.

Keeping format and authentication errors distinct lets each UI say "wrong sync
passphrase" instead of a generic parse failure.

## Cross-line requirements

- The Apple line must decrypt every vector in `sync/vectors.json` to the exact
  `plaintext` string.
- Snapshots produced by the Apple line must be decryptable by the desktop line:
  same magic, flags, KDF parameters, header layout and authenticated-encryption
  scheme. Fresh random salt and IV on every snapshot.
- Ciphertext byte equality is **not** required, because gzip output differs.
- Unknown flag bits must not make a reader reject a snapshot; writers keep them
  at zero.

## Test vectors

`sync/vectors.json` contains fixed envelopes and their expected outcomes:

- `plaintext` vectors must decrypt to the exact string.
- `"expect": "auth-failure"` must fail GCM authentication.
- `"expect": "format-error"` must fail the format checks (bad magic, truncation).
- The `kdf` block restates the parameters above so a port cannot quietly use
  different ones.

The vectors use a fixed salt and IV so they stay stable; **never use those
values in production**. Verify them with:

```bash
node packages/contracts/tools/check-sync-vectors.mjs
```

## Security notes

- The magic and flags are not covered by GCM. Tampering with them can change
  how the header is parsed, but encrypted payloads still fail authentication.
- Unencrypted snapshots have no integrity protection; treat them as legacy and
  migrate users to a passphrase.
- The app requires a passphrase of at least 8 characters. That is an app-level
  policy, not a property of this format.
- The vectors contain no secrets and no user data.
