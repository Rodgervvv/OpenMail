import type { Account, AccountDraft } from '../shared/settings'

/**
 * Prove both mail directions before creating the persisted account. The
 * add-account IPC handler delegates here so the ordering cannot drift:
 * IMAP validation, SMTP validation, then the encrypted store write.
 */
export async function validateAndAddAccount(
  draft: AccountDraft,
  dependencies: {
    testImap: (draft: AccountDraft) => Promise<void>
    testSmtp: (draft: AccountDraft) => Promise<void>
    save: (draft: AccountDraft) => Promise<Account>
  }
): Promise<Account> {
  await dependencies.testImap(draft)
  await dependencies.testSmtp(draft)
  return dependencies.save(draft)
}
