import type { Account, AccountDraft, AccountSetupPhase } from '../shared/settings'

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
  },
  progress?: (phase: AccountSetupPhase) => void
): Promise<Account> {
  progress?.('incoming')
  await dependencies.testImap(draft)
  progress?.('outgoing')
  await dependencies.testSmtp(draft)
  progress?.('saving')
  return dependencies.save(draft)
}
