export type PermissionKind = 'keychain' | 'contacts' | 'folder' | 'logs' | 'localNetwork'

export type PermissionCopyKey =
  | 'mail'
  | 'mailConnection'
  | 'mailNetwork'
  | 'mailAccount'
  | 'mailSend'
  | 'mailUpdate'
  | 'aiSave'
  | 'aiTest'
  | 'aiTestNetwork'
  | 'aiUse'
  | 'aiUseNetwork'
  | 'deviceSyncTest'
  | 'deviceSyncSave'
  | 'deviceSyncSync'
  | 'deviceSyncFolder'
  | 'deviceSyncFolderTest'
  | 'deviceSyncFolderSync'
  | 'deviceSyncNetwork'
  | 'contacts'
  | 'logs'

export type PermissionPromptMode = 'interactive' | 'background'

export type PermissionPrompt = {
  id: string
  kind: PermissionKind
  copy: PermissionCopyKey
  mode: PermissionPromptMode
}

export type PermissionPromptDecision = 'allow' | 'deny'

export type PermissionStatus = 'needs' | 'prompting' | 'allowed' | 'denied' | 'unavailable'

export type PermissionSnapshot = {
  revision: number
  pending: PermissionPrompt[]
  statuses: Record<PermissionKind, PermissionStatus>
}

export type PermissionSettingsTarget = 'contacts' | 'localNetwork'

export type PermissionsApi = {
  getSnapshot: () => Promise<PermissionSnapshot>
  respond: (id: string, decision: PermissionPromptDecision) => Promise<void>
  openSettings: (kind: PermissionSettingsTarget) => Promise<void>
  onChanged: (handler: (snapshot: PermissionSnapshot) => void) => () => void
}
