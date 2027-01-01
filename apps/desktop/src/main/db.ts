import { join } from 'node:path'
import type { Database as DatabaseType } from 'better-sqlite3'
import Database from 'better-sqlite3'
import { app } from 'electron'
import { PENDING_ARCHIVE_STALE_MS } from '../shared/settings'
import {
  extractVerificationCode,
  isVerificationEmail,
  repairStoredVerification
} from './verification'

export type OpenMailDatabase = DatabaseType
let db: DatabaseType | null = null

const SCHEMA = `
CREATE TABLE IF NOT EXISTS messages (
  account_id    TEXT NOT NULL,
  uid_validity  INTEGER NOT NULL,
  uid           INTEGER NOT NULL,
  message_id    TEXT,
  subject       TEXT,
  from_name     TEXT,
  from_address  TEXT,
  to_json       TEXT NOT NULL DEFAULT '[]',
  cc_json       TEXT NOT NULL DEFAULT '[]',
  date_ms       INTEGER NOT NULL,
  flags_json    TEXT NOT NULL DEFAULT '[]',
  seen          INTEGER NOT NULL DEFAULT 0,
  flagged       INTEGER NOT NULL DEFAULT 0,
  is_verification INTEGER NOT NULL DEFAULT 0,
  verification_code TEXT,
  snippet       TEXT,
  body_text     TEXT,
  body_html     TEXT,
  fetched_at_ms INTEGER NOT NULL,
  archived_at_ms INTEGER,
  -- AI verdict columns, added by migration on pre-existing DBs.
  category_id   TEXT,
  ai_summary    TEXT,
  ai_priority   TEXT,
  ai_needs_reply INTEGER,
  categorized_at INTEGER,
  in_reply_to   TEXT,
  thread_key    TEXT,
  PRIMARY KEY (account_id, uid_validity, uid)
);

CREATE INDEX IF NOT EXISTS idx_messages_date ON messages(date_ms DESC);
CREATE INDEX IF NOT EXISTS idx_messages_account_date ON messages(account_id, date_ms DESC);

CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS completed_messages (
  account_id      TEXT    NOT NULL,
  uid_validity    INTEGER NOT NULL,
  uid             INTEGER NOT NULL,
  message_id      TEXT,
  message_date_ms INTEGER NOT NULL,
  completed_at_ms INTEGER NOT NULL,
  last_seen_ms    INTEGER NOT NULL,
  PRIMARY KEY (account_id, uid_validity, uid)
);

CREATE INDEX IF NOT EXISTS idx_completed_messages_account_completed
  ON completed_messages(account_id, completed_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_completed_messages_message_id
  ON completed_messages(account_id, message_id)
  WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_completed_messages_date
  ON completed_messages(message_date_ms);

CREATE TABLE IF NOT EXISTS account_sync_state (
  account_id    TEXT PRIMARY KEY,
  uid_validity  INTEGER,
  last_sync_ms  INTEGER,
  max_uid       INTEGER
);

CREATE TABLE IF NOT EXISTS inline_attachments (
  account_id   TEXT NOT NULL,
  uid_validity INTEGER NOT NULL,
  uid          INTEGER NOT NULL,
  content_id   TEXT NOT NULL,
  mime         TEXT NOT NULL,
  bytes        BLOB NOT NULL,
  PRIMARY KEY (account_id, uid_validity, uid, content_id)
);

CREATE INDEX IF NOT EXISTS idx_inline_attachments_msg
  ON inline_attachments(account_id, uid_validity, uid);

-- Sent and drafts live in their own table so their UIDs (which are scoped to
-- a folder on the server) cannot collide with INBOX UIDs. AI categories,
-- archive and completion are inbox-only concepts and are not stored here.
CREATE TABLE IF NOT EXISTS folder_messages (
  account_id    TEXT NOT NULL,
  folder        TEXT NOT NULL CHECK(folder IN ('sent','drafts')),
  uid_validity  INTEGER NOT NULL,
  uid           INTEGER NOT NULL,
  message_id    TEXT,
  subject       TEXT,
  from_name     TEXT,
  from_address  TEXT,
  to_json       TEXT NOT NULL DEFAULT '[]',
  cc_json       TEXT NOT NULL DEFAULT '[]',
  date_ms       INTEGER NOT NULL,
  flags_json    TEXT NOT NULL DEFAULT '[]',
  seen          INTEGER NOT NULL DEFAULT 0,
  flagged       INTEGER NOT NULL DEFAULT 0,
  snippet       TEXT,
  body_text     TEXT,
  body_html     TEXT,
  fetched_at_ms INTEGER NOT NULL,
  in_reply_to   TEXT,
  thread_key    TEXT,
  PRIMARY KEY (account_id, folder, uid_validity, uid)
);

CREATE INDEX IF NOT EXISTS idx_folder_messages_account_folder_date
  ON folder_messages(account_id, folder, date_ms DESC);

CREATE TABLE IF NOT EXISTS folder_inline_attachments (
  account_id   TEXT NOT NULL,
  folder       TEXT NOT NULL,
  uid_validity INTEGER NOT NULL,
  uid          INTEGER NOT NULL,
  content_id   TEXT NOT NULL,
  mime         TEXT NOT NULL,
  bytes        BLOB NOT NULL,
  PRIMARY KEY (account_id, folder, uid_validity, uid, content_id)
);

CREATE INDEX IF NOT EXISTS idx_folder_attachments_msg
  ON folder_inline_attachments(account_id, folder, uid_validity, uid);

CREATE TABLE IF NOT EXISTS folder_sync_state (
  account_id   TEXT NOT NULL,
  folder       TEXT NOT NULL,
  uid_validity INTEGER,
  last_sync_ms INTEGER,
  PRIMARY KEY (account_id, folder)
);

-- Native folders and labels reported by each account's IMAP server. The
-- canonical inbox/sent/drafts views stay separate: only those global views
-- aggregate mail across accounts.
CREATE TABLE IF NOT EXISTS mailboxes (
  account_id     TEXT NOT NULL,
  path           TEXT NOT NULL,
  name           TEXT NOT NULL,
  delimiter      TEXT NOT NULL DEFAULT '',
  parent_path    TEXT NOT NULL DEFAULT '',
  special_use    TEXT,
  position       INTEGER NOT NULL DEFAULT 0,
  updated_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (account_id, path)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_mailboxes_account_position
  ON mailboxes(account_id, position);

-- Latest server-reported STATUS counts for native folders. Kept separate from
-- mailbox metadata so metadata refreshes do not discard the last known counts.
CREATE TABLE IF NOT EXISTS mailbox_counts (
  account_id      TEXT NOT NULL,
  path            TEXT NOT NULL,
  unseen_count    INTEGER,
  message_count   INTEGER,
  updated_at_ms   INTEGER NOT NULL,
  PRIMARY KEY (account_id, path)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS native_mailbox_messages (
  account_id    TEXT NOT NULL,
  mailbox_path  TEXT NOT NULL,
  uid_validity  INTEGER NOT NULL,
  uid           INTEGER NOT NULL,
  message_id    TEXT,
  subject       TEXT,
  from_name     TEXT,
  from_address  TEXT,
  to_json       TEXT NOT NULL DEFAULT '[]',
  cc_json       TEXT NOT NULL DEFAULT '[]',
  date_ms       INTEGER NOT NULL,
  flags_json    TEXT NOT NULL DEFAULT '[]',
  seen          INTEGER NOT NULL DEFAULT 0,
  flagged       INTEGER NOT NULL DEFAULT 0,
  snippet       TEXT,
  body_text     TEXT,
  body_html     TEXT,
  fetched_at_ms INTEGER NOT NULL,
  in_reply_to   TEXT,
  thread_key    TEXT,
  PRIMARY KEY (account_id, mailbox_path, uid_validity, uid)
);

CREATE INDEX IF NOT EXISTS idx_native_mailbox_messages_date
  ON native_mailbox_messages(account_id, mailbox_path, date_ms DESC);

CREATE TABLE IF NOT EXISTS native_mailbox_inline_attachments (
  account_id    TEXT NOT NULL,
  mailbox_path  TEXT NOT NULL,
  uid_validity  INTEGER NOT NULL,
  uid           INTEGER NOT NULL,
  content_id    TEXT NOT NULL,
  mime          TEXT NOT NULL,
  bytes         BLOB NOT NULL,
  PRIMARY KEY (account_id, mailbox_path, uid_validity, uid, content_id)
);

CREATE TABLE IF NOT EXISTS native_mailbox_sync_state (
  account_id    TEXT NOT NULL,
  mailbox_path  TEXT NOT NULL,
  uid_validity  INTEGER,
  last_sync_ms  INTEGER,
  PRIMARY KEY (account_id, mailbox_path)
);

-- Per-account derived address book. Populated from every message we sync
-- (from/to/cc) and every SMTP draft we send. One row per (account, address)
-- pair so the same contact seen from two of our accounts keeps independent
-- counters. Addresses are stored lowercased; display_name holds the most
-- recent non-empty name we've seen.
CREATE TABLE IF NOT EXISTS contacts (
  account_id     TEXT    NOT NULL,
  address        TEXT    NOT NULL,
  display_name   TEXT,
  first_seen_ms  INTEGER NOT NULL,
  last_seen_ms   INTEGER NOT NULL,
  sent_count     INTEGER NOT NULL DEFAULT 0,
  received_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, address)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_contacts_recent
  ON contacts(account_id, last_seen_ms DESC);
CREATE INDEX IF NOT EXISTS idx_contacts_address
  ON contacts(address);

-- User's macOS Contacts app, imported on demand via CNContactStore. Takes
-- priority over \`contacts.display_name\` for the same address — the user's
-- own address book is the source of truth for names (e.g., "my wife" stays
-- my wife, not "Mamá de XX" as some random sender once labeled her).
-- One row per address; a single Mac contact with N emails becomes N rows.
CREATE TABLE IF NOT EXISTS mac_contacts (
  address        TEXT    NOT NULL PRIMARY KEY,
  display_name   TEXT    NOT NULL,
  /** Apple identifier for the source CNContact; lets us update in-place. */
  source_id      TEXT,
  imported_at_ms INTEGER NOT NULL
) WITHOUT ROWID;

-- Buffer for cross-device verdicts whose target message isn't cached locally
-- yet. Populated during device sync; drained whenever IMAP upserts a message
-- whose message_id matches a buffered event. Verdicts are idempotent, so
-- re-applying is harmless; the buffer just avoids the "AI re-runs on a
-- message another device already categorized" case while a new device is
-- still backfilling IMAP. The event_id column carries the record's updatedAt.
CREATE TABLE IF NOT EXISTS cloud_event_buffer (
  message_id     TEXT    NOT NULL PRIMARY KEY,
  category_id    TEXT,
  ai_summary     TEXT,
  ai_priority    TEXT,
  ai_needs_reply INTEGER,
  categorized_at INTEGER NOT NULL,
  /** Event id so older buffered payloads lose to newer ones on upsert. */
  event_id       INTEGER NOT NULL
) WITHOUT ROWID;

-- Pending user-initiated archive / unarchive batches. The message list and
-- sidebar counts render as if each pending row had already been applied; the
-- actual IMAP round-trip fires after the defer window (5s) unless the user
-- undoes the batch. One batch can hold many messages,
-- all committed or cancelled as a unit.
CREATE TABLE IF NOT EXISTS pending_action_batches (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  mode         TEXT    NOT NULL CHECK(mode IN ('archive','unarchive')),
  scheduled_at INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_actions (
  batch_id   INTEGER NOT NULL REFERENCES pending_action_batches(id) ON DELETE CASCADE,
  account_id TEXT    NOT NULL,
  uid        INTEGER NOT NULL,
  PRIMARY KEY (account_id, uid)
);

CREATE INDEX IF NOT EXISTS idx_pending_actions_batch
  ON pending_actions(batch_id);

CREATE TABLE IF NOT EXISTS board_definitions (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  title_key    TEXT,
  icon         TEXT NOT NULL DEFAULT 'LayoutList',
  description  TEXT NOT NULL DEFAULT '',
  rule_json    TEXT,
  enabled      INTEGER NOT NULL DEFAULT 1,
  position     INTEGER NOT NULL DEFAULT 0,
  built_in     INTEGER NOT NULL DEFAULT 0,
  revision     INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_board_definitions_position
  ON board_definitions(position, created_at);

CREATE TABLE IF NOT EXISTS board_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS smart_board_settings (
  board       TEXT PRIMARY KEY,
  enabled     INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  rule_json   TEXT,
  revision    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS smart_board_completions (
  board      TEXT NOT NULL,
  account_id TEXT NOT NULL,
  message_key TEXT NOT NULL,
  batch      TEXT NOT NULL,
  PRIMARY KEY (board, account_id, message_key)
);

CREATE INDEX IF NOT EXISTS idx_smart_board_completions_batch
  ON smart_board_completions(board, batch);

CREATE TABLE IF NOT EXISTS smart_board_suppressions (
  board       TEXT NOT NULL,
  account_id  TEXT NOT NULL,
  message_key TEXT NOT NULL,
  batch       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (board, account_id, message_key)
);

CREATE INDEX IF NOT EXISTS idx_smart_board_suppressions_batch
  ON smart_board_suppressions(board, batch);

-- Ordinary (and inline) MIME attachments. Knowledge of an attachment is kept
-- even when its bytes were not downloaded, so clients can report partial data
-- instead of pretending a message has no attachments.
CREATE TABLE IF NOT EXISTS message_attachments (
  account_id     TEXT    NOT NULL,
  folder         TEXT    NOT NULL,
  uid_validity   INTEGER NOT NULL,
  uid            INTEGER NOT NULL,
  attachment_id  TEXT    NOT NULL,
  filename       TEXT    NOT NULL,
  mime           TEXT    NOT NULL,
  size_bytes     INTEGER NOT NULL DEFAULT 0,
  disposition    TEXT    NOT NULL DEFAULT 'attachment',
  content_id     TEXT,
  bytes          BLOB,
  PRIMARY KEY (account_id, folder, uid_validity, uid, attachment_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_message_attachments_message
  ON message_attachments(account_id, folder, uid_validity, uid);

-- Agent-editable drafts live independently of the read-only server Drafts
-- cache. A draft can be optionally appended to the server Drafts mailbox.
CREATE TABLE IF NOT EXISTS local_drafts (
  id                    TEXT PRIMARY KEY,
  account_id            TEXT NOT NULL,
  kind                  TEXT NOT NULL DEFAULT 'new',
  in_reply_to_message_id TEXT,
  to_json               TEXT NOT NULL DEFAULT '[]',
  cc_json               TEXT NOT NULL DEFAULT '[]',
  bcc_json              TEXT NOT NULL DEFAULT '[]',
  subject               TEXT NOT NULL DEFAULT '',
  body_text             TEXT NOT NULL DEFAULT '',
  body_html             TEXT,
  status                TEXT NOT NULL DEFAULT 'draft',
  revision              INTEGER NOT NULL DEFAULT 1,
  created_at_ms         INTEGER NOT NULL,
  updated_at_ms         INTEGER NOT NULL,
  server_draft_path     TEXT,
  server_draft_uid      INTEGER,
  server_draft_uidvalidity INTEGER,
  delivery_message_id   TEXT,
  sent_message_id       TEXT,
  status_detail         TEXT
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_local_drafts_account_updated
  ON local_drafts(account_id, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS local_draft_attachments (
  draft_id      TEXT NOT NULL REFERENCES local_drafts(id) ON DELETE CASCADE,
  attachment_id TEXT NOT NULL,
  filename      TEXT NOT NULL,
  mime          TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  bytes         BLOB NOT NULL,
  PRIMARY KEY (draft_id, attachment_id)
) WITHOUT ROWID;

-- MCP service, client grants and receipts. Tokens are never stored in clear:
-- token_hash is SHA-256 of a random 256-bit bearer credential.
CREATE TABLE IF NOT EXISTS mcp_service (
  id       INTEGER PRIMARY KEY CHECK(id = 1),
  enabled  INTEGER NOT NULL DEFAULT 0,
  paused   INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO mcp_service(id, enabled, paused) VALUES (1, 0, 0);

CREATE TABLE IF NOT EXISTS mcp_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_clients (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  token_hash       TEXT NOT NULL UNIQUE,
  preset           TEXT NOT NULL,
  grant_json       TEXT NOT NULL,
  scope_json       TEXT NOT NULL,
  created_at_ms    INTEGER NOT NULL,
  approved_at_ms   INTEGER,
  expires_at_ms    INTEGER,
  revoked_at_ms    INTEGER,
  last_used_at_ms  INTEGER,
  revision         INTEGER NOT NULL DEFAULT 1
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_approvals (
  id              TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL,
  client_revision INTEGER NOT NULL DEFAULT 1,
  tool            TEXT NOT NULL,
  capability      TEXT NOT NULL,
  kind            TEXT NOT NULL,
  input_hash      TEXT NOT NULL,
  input_json      TEXT NOT NULL,
  preview_json    TEXT NOT NULL,
  items_json      TEXT,
  status          TEXT NOT NULL,
  created_at_ms   INTEGER NOT NULL,
  expires_at_ms   INTEGER NOT NULL,
  decided_at_ms   INTEGER,
  result_summary  TEXT,
  result_json     TEXT,
  error_text      TEXT,
  undo_id         TEXT,
  activity_id     TEXT,
  selected_item_ids_json TEXT
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_mcp_approvals_status_created
  ON mcp_approvals(status, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS mcp_activity (
  id              TEXT PRIMARY KEY,
  at_ms           INTEGER NOT NULL,
  client_id       TEXT,
  client_name     TEXT NOT NULL,
  tool            TEXT NOT NULL,
  summary         TEXT NOT NULL,
  status          TEXT NOT NULL,
  account_ids_json TEXT NOT NULL DEFAULT '[]',
  undo_id         TEXT,
  capability      TEXT,
  item_count      INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_mcp_activity_at ON mcp_activity(at_ms DESC);

CREATE TABLE IF NOT EXISTS mcp_undo (
  id              TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL,
  label           TEXT NOT NULL,
  created_at_ms   INTEGER NOT NULL,
  expires_at_ms   INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'available',
  entries_json    TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_idempotency (
  client_id       TEXT NOT NULL,
  request_key     TEXT NOT NULL,
  tool            TEXT NOT NULL,
  input_hash      TEXT NOT NULL,
  response_json   TEXT NOT NULL,
  created_at_ms   INTEGER NOT NULL,
  PRIMARY KEY (client_id, request_key)
) WITHOUT ROWID;

-- A durable, cursor-addressable change journal for OpenMail-managed caches.
-- Server-only history searches are deliberately not journaled here.
CREATE TABLE IF NOT EXISTS mcp_change_log (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms         INTEGER NOT NULL,
  account_id    TEXT NOT NULL,
  folder        TEXT NOT NULL,
  uid_validity  INTEGER NOT NULL,
  uid           INTEGER NOT NULL,
  message_id    TEXT,
  change_kind   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mcp_change_log_account_seq
  ON mcp_change_log(account_id, seq);

-- Optional, explicitly approved rules for future synced messages. They are
-- evaluated in the main process and can only use the actions validated by
-- the MCP application layer (never shell commands or scripts).
CREATE TABLE IF NOT EXISTS mcp_rules (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  conditions_json TEXT NOT NULL,
  actions_json    TEXT NOT NULL,
  account_ids_json TEXT NOT NULL,
  created_at_ms   INTEGER NOT NULL,
  updated_at_ms   INTEGER NOT NULL,
  revision        INTEGER NOT NULL DEFAULT 1,
  previous_json   TEXT,
  created_by_client TEXT
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_rule_hits (
  rule_id     TEXT NOT NULL,
  account_id  TEXT NOT NULL,
  uid_validity INTEGER NOT NULL,
  uid         INTEGER NOT NULL,
  at_ms       INTEGER NOT NULL,
  batch_id    TEXT,
  PRIMARY KEY (rule_id, account_id, uid_validity, uid)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_panel_proposals (
  id          TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  title       TEXT NOT NULL,
  proposal_json TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  created_at_ms INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_tasks (
  id           TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL,
  tool         TEXT NOT NULL,
  status       TEXT NOT NULL,
  progress     INTEGER NOT NULL DEFAULT 0,
  total        INTEGER,
  message      TEXT NOT NULL DEFAULT '',
  result_json  TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) WITHOUT ROWID;

-- Mail mutations made by the MCP tools or by their normal sync path. Each
-- trigger only records a lightweight reference, never a body or attachment.
CREATE TRIGGER IF NOT EXISTS mcp_log_message_insert
AFTER INSERT ON messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  VALUES (CAST(strftime('%s','now') AS INTEGER) * 1000, NEW.account_id, 'inbox', NEW.uid_validity, NEW.uid, NEW.message_id, 'upserted');
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_message_update
AFTER UPDATE OF message_id, subject, snippet, body_text, body_html, flags_json, seen, flagged,
                category_id, ai_summary, ai_priority, ai_needs_reply, archived_at_ms
ON messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  VALUES (CAST(strftime('%s','now') AS INTEGER) * 1000, NEW.account_id, 'inbox', NEW.uid_validity, NEW.uid, NEW.message_id, 'updated');
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_message_delete
AFTER DELETE ON messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  VALUES (CAST(strftime('%s','now') AS INTEGER) * 1000, OLD.account_id, 'inbox', OLD.uid_validity, OLD.uid, OLD.message_id, 'deleted');
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_folder_message_insert
AFTER INSERT ON folder_messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  VALUES (CAST(strftime('%s','now') AS INTEGER) * 1000, NEW.account_id, NEW.folder, NEW.uid_validity, NEW.uid, NEW.message_id, 'upserted');
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_folder_message_update
AFTER UPDATE OF message_id, subject, snippet, body_text, body_html, flags_json, seen, flagged
ON folder_messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  VALUES (CAST(strftime('%s','now') AS INTEGER) * 1000, NEW.account_id, NEW.folder, NEW.uid_validity, NEW.uid, NEW.message_id, 'updated');
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_folder_message_delete
AFTER DELETE ON folder_messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  VALUES (CAST(strftime('%s','now') AS INTEGER) * 1000, OLD.account_id, OLD.folder, OLD.uid_validity, OLD.uid, OLD.message_id, 'deleted');
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_native_message_insert
AFTER INSERT ON native_mailbox_messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  VALUES (CAST(strftime('%s','now') AS INTEGER) * 1000, NEW.account_id, 'mailbox:' || NEW.mailbox_path, NEW.uid_validity, NEW.uid, NEW.message_id, 'upserted');
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_native_message_update
AFTER UPDATE OF message_id, subject, snippet, body_text, body_html, flags_json, seen, flagged
ON native_mailbox_messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  VALUES (CAST(strftime('%s','now') AS INTEGER) * 1000, NEW.account_id, 'mailbox:' || NEW.mailbox_path, NEW.uid_validity, NEW.uid, NEW.message_id, 'updated');
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_native_message_delete
AFTER DELETE ON native_mailbox_messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  VALUES (CAST(strftime('%s','now') AS INTEGER) * 1000, OLD.account_id, 'mailbox:' || OLD.mailbox_path, OLD.uid_validity, OLD.uid, OLD.message_id, 'deleted');
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_completed_insert
AFTER INSERT ON completed_messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  SELECT CAST(strftime('%s','now') AS INTEGER) * 1000, m.account_id, 'inbox', m.uid_validity, m.uid, m.message_id, 'updated'
  FROM messages m
  WHERE m.account_id = NEW.account_id AND m.uid_validity = NEW.uid_validity AND m.uid = NEW.uid;
END;

CREATE TRIGGER IF NOT EXISTS mcp_log_completed_delete
AFTER DELETE ON completed_messages
BEGIN
  INSERT INTO mcp_change_log(at_ms, account_id, folder, uid_validity, uid, message_id, change_kind)
  SELECT CAST(strftime('%s','now') AS INTEGER) * 1000, m.account_id, 'inbox', m.uid_validity, m.uid, m.message_id, 'updated'
  FROM messages m
  WHERE m.account_id = OLD.account_id AND m.uid_validity = OLD.uid_validity AND m.uid = OLD.uid;
END;
`

export function initDb(databasePath?: string): DatabaseType {
  if (db) return db
  const file = databasePath ?? join(app.getPath('userData'), 'cache.sqlite')
  const instance = new Database(file)
  instance.pragma('journal_mode = WAL')
  instance.pragma('synchronous = NORMAL')
  instance.exec(SCHEMA)
  migrate(instance)
  db = instance
  return instance
}

/**
 * Lightweight forward-only migrations — additive columns we added after the
 * initial schema. `CREATE TABLE IF NOT EXISTS` takes care of brand-new DBs;
 * this handles existing user DBs that were built with an older shape.
 */
function migrate(instance: DatabaseType): void {
  const taskCols = new Set(
    (instance.prepare(`PRAGMA table_info(mcp_tasks)`).all() as { name: string }[]).map(
      (c) => c.name
    )
  )
  if (!taskCols.has('result_json')) {
    instance.exec(`ALTER TABLE mcp_tasks ADD COLUMN result_json TEXT`)
  }
  const cols = instance.prepare(`PRAGMA table_info(messages)`).all() as { name: string }[]
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('category_id')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN category_id TEXT`)
  }
  if (!names.has('ai_summary')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN ai_summary TEXT`)
  }
  if (!names.has('ai_priority')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN ai_priority TEXT`)
  }
  if (!names.has('ai_needs_reply')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN ai_needs_reply INTEGER`)
  }
  if (!names.has('categorized_at')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN categorized_at INTEGER`)
  }
  if (!names.has('archived_at_ms')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN archived_at_ms INTEGER`)
  }
  if (!names.has('in_reply_to')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN in_reply_to TEXT`)
  }
  if (!names.has('thread_key')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN thread_key TEXT`)
  }
  if (!names.has('is_verification')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN is_verification INTEGER NOT NULL DEFAULT 0`)
    // Backfill the local OTP flag for rows cached before this column existed.
    // The detector only looks at text already stored locally, so no network
    // work is involved and the scan runs once per schema upgrade.
    const detectorRows = instance
      .prepare(`SELECT account_id, uid_validity, uid, subject, snippet, body_text FROM messages`)
      .all() as {
      account_id: string
      uid_validity: number
      uid: number
      subject: string | null
      snippet: string | null
      body_text: string | null
    }[]
    if (detectorRows.length > 0) {
      const update = instance.prepare(
        `UPDATE messages SET is_verification = ?
         WHERE account_id = ? AND uid_validity = ? AND uid = ?`
      )
      instance.transaction((rows: typeof detectorRows) => {
        for (const row of rows) {
          const body = row.body_text || row.snippet
          update.run(
            isVerificationEmail(row.subject, body) ? 1 : 0,
            row.account_id,
            row.uid_validity,
            row.uid
          )
        }
      })(detectorRows)
    }
  }
  instance.exec(`CREATE INDEX IF NOT EXISTS idx_messages_verification ON messages(is_verification)`)
  if (!names.has('verification_code')) {
    instance.exec(`ALTER TABLE messages ADD COLUMN verification_code TEXT`)
    // Fill the display/copy code for messages tagged before this column
    // existed. The text is already local; no network work is involved.
    const codeRows = instance
      .prepare(
        `SELECT account_id, uid_validity, uid, subject, snippet, body_text
         FROM messages WHERE is_verification = 1`
      )
      .all() as {
      account_id: string
      uid_validity: number
      uid: number
      subject: string | null
      snippet: string | null
      body_text: string | null
    }[]
    if (codeRows.length > 0) {
      const update = instance.prepare(
        `UPDATE messages SET verification_code = ?
         WHERE account_id = ? AND uid_validity = ? AND uid = ?`
      )
      instance.transaction((rows: typeof codeRows) => {
        for (const row of rows) {
          const code = extractVerificationCode(row.subject, row.body_text || row.snippet)
          if (code) update.run(code, row.account_id, row.uid_validity, row.uid)
        }
      })(codeRows)
    }
  }
  instance.exec(`CREATE INDEX IF NOT EXISTS idx_messages_category ON messages(category_id)`)
  instance.exec(`CREATE INDEX IF NOT EXISTS idx_messages_archived ON messages(archived_at_ms)`)
  instance.exec(`CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_key)`)
  // Cross-device overlays are looked up by Message-Id every sync round.
  instance.exec(`CREATE INDEX IF NOT EXISTS idx_messages_message_id ON messages(message_id)`)

  // Track the highest UID from the last successful inbox pass so messages
  // brought in by a wider fetch window are not mistaken for new arrivals.
  const syncCols = instance.prepare(`PRAGMA table_info(account_sync_state)`).all() as {
    name: string
  }[]
  const syncNames = new Set(syncCols.map((column) => column.name))
  if (!syncNames.has('max_uid')) {
    instance.exec(`ALTER TABLE account_sync_state ADD COLUMN max_uid INTEGER`)
    instance.exec(`
      UPDATE account_sync_state
      SET max_uid = MAX(
        COALESCE((
          SELECT MAX(uid) FROM messages
          WHERE messages.account_id = account_sync_state.account_id
            AND messages.uid_validity = account_sync_state.uid_validity
        ), 0),
        COALESCE((
          SELECT MAX(uid) FROM completed_messages
          WHERE completed_messages.account_id = account_sync_state.account_id
            AND completed_messages.uid_validity = account_sync_state.uid_validity
        ), 0)
      )
      WHERE max_uid IS NULL AND last_sync_ms > 0
    `)
  }
  // Backfill rows synced before thread tracking: their own Message-Id is the
  // best thread root we have (an old message might name a newer root, but
  // self-rooting groups replies one level off — acceptable.)
  instance.exec(
    `UPDATE messages SET thread_key = message_id WHERE thread_key IS NULL AND message_id IS NOT NULL`
  )
  // Existing caches may contain verification mail that an older model pass
  // labeled high. The effective view already hides it from Important, while
  // this one-time normalization keeps the stored raw verdict consistent.
  instance.exec(
    `UPDATE messages SET ai_priority = NULL
     WHERE is_verification = 1 AND ai_priority = 'high'`
  )
  instance.exec(`
    CREATE TABLE IF NOT EXISTS ai_summaries (
      kind       TEXT    NOT NULL CHECK(kind IN ('digest','thread')),
      scope_key  TEXT    NOT NULL,
      content_json TEXT  NOT NULL,
      generated_at INTEGER NOT NULL,
      PRIMARY KEY (kind, scope_key)
    )
  `)

  // The cloud-event buffer gained priority/needs-reply columns after the AI
  // verdict expanded. Older user DBs get them added in place.
  const bufferCols = instance.prepare(`PRAGMA table_info(cloud_event_buffer)`).all() as {
    name: string
  }[]
  const bufferNames = new Set(bufferCols.map((c) => c.name))
  if (!bufferNames.has('ai_priority')) {
    instance.exec(`ALTER TABLE cloud_event_buffer ADD COLUMN ai_priority TEXT`)
  }
  if (!bufferNames.has('ai_needs_reply')) {
    instance.exec(`ALTER TABLE cloud_event_buffer ADD COLUMN ai_needs_reply INTEGER`)
  }
  instance.exec(`
    CREATE TABLE IF NOT EXISTS completed_messages (
      account_id      TEXT    NOT NULL,
      uid_validity    INTEGER NOT NULL,
      uid             INTEGER NOT NULL,
      message_id      TEXT,
      message_date_ms INTEGER NOT NULL,
      completed_at_ms INTEGER NOT NULL,
      last_seen_ms    INTEGER NOT NULL,
      PRIMARY KEY (account_id, uid_validity, uid)
    )
  `)
  instance.exec(`
    CREATE INDEX IF NOT EXISTS idx_completed_messages_account_completed
      ON completed_messages(account_id, completed_at_ms DESC)
  `)
  instance.exec(`
    CREATE INDEX IF NOT EXISTS idx_completed_messages_message_id
      ON completed_messages(account_id, message_id)
      WHERE message_id IS NOT NULL
  `)
  instance.exec(`
    CREATE INDEX IF NOT EXISTS idx_completed_messages_date
      ON completed_messages(message_date_ms)
  `)

  const addMissingColumns = (table: string, additions: Record<string, string>): void => {
    const existing = new Set(
      (instance.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
        (column) => column.name
      )
    )
    for (const [column, definition] of Object.entries(additions)) {
      if (!existing.has(column)) {
        instance.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
      }
    }
  }
  addMissingColumns('mcp_approvals', {
    client_revision: 'INTEGER NOT NULL DEFAULT 1',
    result_json: 'TEXT',
    activity_id: 'TEXT',
    selected_item_ids_json: 'TEXT'
  })
  addMissingColumns('local_drafts', {
    delivery_message_id: 'TEXT',
    sent_message_id: 'TEXT',
    status_detail: 'TEXT'
  })
  addMissingColumns('mcp_activity', {
    capability: 'TEXT',
    item_count: 'INTEGER NOT NULL DEFAULT 0'
  })
  addMissingColumns('mcp_rules', {
    previous_json: 'TEXT',
    created_by_client: 'TEXT'
  })
  addMissingColumns('mcp_rule_hits', {
    batch_id: 'TEXT'
  })

  // Drop any stale view (its definition is tied to the pending tables), then
  // recreate so schema tweaks here are picked up without a manual wipe.
  instance.exec(`DROP VIEW IF EXISTS messages_effective`)
  instance.exec(`
    CREATE VIEW messages_effective AS
    SELECT m.*,
      CASE
        WHEN m.is_verification = 1 THEN NULL
        ELSE m.ai_priority
      END AS effective_ai_priority,
      COALESCE(cu.completed_at_ms, cm.completed_at_ms) AS completed_at_ms,
      CASE
        WHEN pab.mode = 'archive' THEN 1
        WHEN pab.mode = 'unarchive' THEN 0
        WHEN m.archived_at_ms IS NOT NULL THEN 1
        ELSE 0
      END AS effective_archived,
      CASE
        WHEN COALESCE(cu.completed_at_ms, cm.completed_at_ms) IS NOT NULL THEN 1
        ELSE 0
      END AS effective_completed,
      pab.mode AS pending_mode,
      pab.id   AS pending_batch_id
    FROM messages m
    LEFT JOIN pending_actions pa
      ON pa.account_id = m.account_id AND pa.uid = m.uid
    LEFT JOIN pending_action_batches pab
      ON pab.id = pa.batch_id
     AND pab.created_at >= CAST(strftime('%s', 'now') AS INTEGER) * 1000 - ${PENDING_ARCHIVE_STALE_MS}
    LEFT JOIN (
      SELECT account_id, uid_validity, uid, MAX(completed_at_ms) AS completed_at_ms
      FROM completed_messages
      GROUP BY account_id, uid_validity, uid
    ) cu
      ON cu.account_id = m.account_id
     AND cu.uid_validity = m.uid_validity
     AND cu.uid = m.uid
    LEFT JOIN (
      SELECT account_id, message_id, MAX(completed_at_ms) AS completed_at_ms
      FROM completed_messages
      WHERE message_id IS NOT NULL
      GROUP BY account_id, message_id
    ) cm
      ON cm.account_id = m.account_id
     AND cm.message_id = m.message_id
     AND m.message_id IS NOT NULL
  `)
  instance.exec(`
    DROP TRIGGER IF EXISTS mcp_log_message_insert;
    DROP TRIGGER IF EXISTS mcp_log_message_update;
    DROP TRIGGER IF EXISTS mcp_log_message_delete;
    DROP TRIGGER IF EXISTS mcp_log_folder_message_insert;
    DROP TRIGGER IF EXISTS mcp_log_folder_message_update;
    DROP TRIGGER IF EXISTS mcp_log_folder_message_delete;
    DROP TRIGGER IF EXISTS mcp_log_native_message_insert;
    DROP TRIGGER IF EXISTS mcp_log_native_message_update;
    DROP TRIGGER IF EXISTS mcp_log_native_message_delete;
    DROP TRIGGER IF EXISTS mcp_log_completed_insert;
    DROP TRIGGER IF EXISTS mcp_log_completed_delete;
  `)
  const triggersSql = SCHEMA.slice(
    SCHEMA.indexOf('CREATE TRIGGER IF NOT EXISTS mcp_log_message_insert')
  )
  instance.exec(triggersSql)
  repairStoredVerificationRows(instance)
}

const VERIFICATION_REPAIR_KEY = ['verification', 'repair', '2'].join('.')

function repairStoredVerificationRows(instance: DatabaseType): void {
  const done = instance.prepare(`SELECT 1 FROM app_meta WHERE key = ?`).get(VERIFICATION_REPAIR_KEY)
  if (done) return
  const rows = instance
    .prepare(
      `SELECT account_id, uid_validity, uid, subject, snippet, body_text, body_html, verification_code
       FROM messages WHERE is_verification = 1`
    )
    .all() as {
    account_id: string
    uid_validity: number
    uid: number
    subject: string | null
    snippet: string | null
    body_text: string | null
    body_html: string | null
    verification_code: string | null
  }[]
  const update = instance.prepare(
    `UPDATE messages SET is_verification = ?, verification_code = ?
     WHERE account_id = ? AND uid_validity = ? AND uid = ?`
  )
  const mark = instance.prepare(`INSERT INTO app_meta(key, value) VALUES (?, ?)`)
  instance.transaction(() => {
    for (const row of rows) {
      const body = row.body_text || row.body_html || row.snippet || ''
      const repaired = repairStoredVerification(row.subject, body, row.verification_code)
      if (!repaired) continue
      update.run(
        repaired.isVerification ? 1 : 0,
        repaired.verificationCode,
        row.account_id,
        row.uid_validity,
        row.uid
      )
    }
    mark.run(VERIFICATION_REPAIR_KEY, String(Date.now()))
  })()
}

export function getDb(): DatabaseType {
  if (!db) throw new Error('Database not initialized — call initDb() first.')
  return db
}

/** Close the singleton database; used by isolated tests and clean shutdown. */
export function closeDb(): void {
  if (!db) return
  db.close()
  db = null
}
