// Development-only: seeds the native app's database with an account that
// points at Tools/mock-imap.mjs, plus two sample categories.
//
// The shipping app has no demo data; this script exists so the IMAP client and
// the UI can be exercised without a real mailbox. Run it, launch OpenMail, and
// start the mock server first.
//
//   node Tools/mock-imap.mjs &
//   swift run --package-path apps/apple SeedMockAccount   (or run this file)
//
// Because the app owns SQLite and the keychain entry, the simplest path is to
// write the same rows directly with sqlite3 using the app's database path:
//
//   ~/Library/Application Support/OpenMailNative/mail.sqlite
//
// See the SQL at the bottom of this file.

import Foundation

print("""
Seed the native app with the mock IMAP account by inserting directly:

  DB="$HOME/Library/Application Support/OpenMailNative/mail.sqlite"

  sqlite3 "$DB" "INSERT OR REPLACE INTO accounts
    (id, display_name, email, username, provider_id,
     imap_host, imap_port, imap_enc, smtp_host, smtp_port, smtp_enc, created_at)
    VALUES
    ('11111111-1111-1111-1111-111111111111', 'Mock Mailbox',
     'rodger@example.com', 'rodger', 'custom',
     '127.0.0.1', 1993, 'plain', '127.0.0.1', 1025, 'plain',
     strftime('%s','now')*1000);"

Then add the account password to the keychain (the app reads it from there):

  security add-generic-password -s com.rodgervvv.openmail.native \\
    -a account-password.11111111-1111-1111-1111-111111111111 -w test -U

Start Tools/mock-imap.mjs before launching the app.
""")
