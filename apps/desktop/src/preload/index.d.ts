import type { ElectronAPI } from '@electron-toolkit/preload'
import type { PermissionsApi } from '../shared/permissions'
import type {
  AccountsApi,
  AiApi,
  AppApi,
  ContactsApi,
  DeviceSyncApi,
  MailboxesApi,
  MenuBarApi,
  MessagesApi,
  SettingsApi,
  SyncApi
} from '../shared/settings'
import type { McpApi } from '../shared/mcp'
import type { SmartBoardsApi } from '../shared/smart-boards'

declare global {
  interface Window {
    electron: ElectronAPI
    api: {
      settings: SettingsApi
      accounts: AccountsApi
      mailboxes: MailboxesApi
      messages: MessagesApi
      smartBoards: SmartBoardsApi
      mcp: McpApi
      sync: SyncApi
      ai: AiApi
      contacts: ContactsApi
      deviceSync: DeviceSyncApi
      permissions: PermissionsApi
      menuBar: MenuBarApi
      app: AppApi
    }
  }
}
