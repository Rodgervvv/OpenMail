import { electronAPI } from '@electron-toolkit/preload'
import { contextBridge, ipcRenderer } from 'electron'
import type { UiLanguage } from '../shared/i18n'
import type { McpApi } from '../shared/mcp'
import type { PermissionsApi } from '../shared/permissions'
import type {
  Account,
  AccountDraft,
  AccountSetupPhase,
  AccountsApi,
  AccountUpdateDraft,
  AiAnalysisProgress,
  AiApi,
  AiApiConfig,
  AiApiCredentials,
  AiApiTestResult,
  AiDigestRequest,
  AiDigestResult,
  AiDraftReplyRequest,
  AiFeatureToggles,
  AiModel,
  AiPriority,
  AiReanalyzeRequest,
  AiReanalyzeResult,
  AiReplyPreferences,
  AiRewriteRequest,
  AiRewriteResult,
  AiThreadSummary,
  AiUsageSummary,
  AppApi,
  AppIconStyle,
  AppInfo,
  AppNavigation,
  CategorizationResult,
  Category,
  CategoryAction,
  CategoryCountMode,
  CompletedBatch,
  Contact,
  ContactsApi,
  ContactsQuery,
  DeviceSyncApi,
  DeviceSyncConfig,
  DeviceSyncSetup,
  EmailDraft,
  ExportLogsResult,
  FetchSummary,
  MacContactsImportResult,
  MacContactsState,
  MacContactsStatus,
  Mailbox,
  MailboxesApi,
  MailFetchRequest,
  MailMoveFailure,
  MailSyncSnapshot,
  MenuBarApi,
  Message,
  MessageCounts,
  MessageFolder,
  MessagesApi,
  MessagesChange,
  MessagesQuery,
  MessageWithBody,
  PendingArchiveBatch,
  SenderGroupingConfig,
  SettingsApi,
  SummaryLanguage,
  SyncApi,
  ThemePreference,
  UiSettings,
  UpdateState,
  WindowStyle
} from '../shared/settings'
import type { SmartBoardsApi } from '../shared/smart-boards'

const settings: SettingsApi = {
  setAiEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('settings:setAiEnabled', enabled) as Promise<UiSettings>,
  get: () => ipcRenderer.invoke('settings:get') as Promise<UiSettings>,
  setAiApi: (credentials: AiApiCredentials) =>
    ipcRenderer.invoke('settings:setAiApi', credentials) as Promise<UiSettings>,
  listModels: (config: AiApiConfig, apiKey?: string) =>
    ipcRenderer.invoke('settings:listModels', config, apiKey) as Promise<AiModel[]>,
  testAiApi: (credentials: AiApiCredentials) =>
    ipcRenderer.invoke('settings:testAiApi', credentials) as Promise<AiApiTestResult>,
  setSyncFromMs: (ms: number) =>
    ipcRenderer.invoke('settings:setSyncFromMs', ms) as Promise<UiSettings>,
  setPollIntervalMinutes: (minutes: number) =>
    ipcRenderer.invoke('settings:setPollIntervalMinutes', minutes) as Promise<UiSettings>,
  setLoadRemoteImages: (enabled: boolean) =>
    ipcRenderer.invoke('settings:setLoadRemoteImages', enabled) as Promise<UiSettings>,
  setCategories: (
    categories: Category[],
    uncategorizedAction: CategoryAction,
    allowUncategorized: boolean,
    uncategorizedCountMode: CategoryCountMode
  ) =>
    ipcRenderer.invoke(
      'settings:setCategories',
      categories,
      uncategorizedAction,
      allowUncategorized,
      uncategorizedCountMode
    ) as Promise<UiSettings>,
  reorderCategories: (orderedIds: string[]) =>
    ipcRenderer.invoke('settings:reorderCategories', orderedIds) as Promise<UiSettings>,
  setTheme: (theme: ThemePreference) =>
    ipcRenderer.invoke('settings:setTheme', theme) as Promise<UiSettings>,
  setWindowStyle: (style: WindowStyle) =>
    ipcRenderer.invoke('settings:setWindowStyle', style) as Promise<UiSettings>,
  setIconStyle: (style: AppIconStyle) =>
    ipcRenderer.invoke('settings:setIconStyle', style) as Promise<UiSettings>,
  setMenuBar: (config) => ipcRenderer.invoke('settings:setMenuBar', config) as Promise<UiSettings>,
  setUseSystemAccent: (enabled: boolean) =>
    ipcRenderer.invoke('settings:setUseSystemAccent', enabled) as Promise<UiSettings>,
  setSummaryLanguage: (language: SummaryLanguage) =>
    ipcRenderer.invoke('settings:setSummaryLanguage', language) as Promise<UiSettings>,
  setUiLanguage: (language: UiLanguage) =>
    ipcRenderer.invoke('settings:setUiLanguage', language) as Promise<UiSettings>,
  setAiReplyPreferences: (preferences: AiReplyPreferences) =>
    ipcRenderer.invoke('settings:setAiReplyPreferences', preferences) as Promise<UiSettings>,
  setAiFeatures: (features: AiFeatureToggles) =>
    ipcRenderer.invoke('settings:setAiFeatures', features) as Promise<UiSettings>,
  setSenderGrouping: (config: SenderGroupingConfig) =>
    ipcRenderer.invoke('settings:setSenderGrouping', config) as Promise<UiSettings>,
  getAiUsage: () => ipcRenderer.invoke('settings:getAiUsage') as Promise<AiUsageSummary>,
  resetAiUsage: () => ipcRenderer.invoke('settings:resetAiUsage') as Promise<AiUsageSummary>
}

const accounts: AccountsApi = {
  list: () => ipcRenderer.invoke('accounts:list') as Promise<Account[]>,
  test: (draft: AccountDraft) => ipcRenderer.invoke('accounts:test', draft) as Promise<void>,
  add: (draft, operationId) =>
    ipcRenderer.invoke('accounts:add', draft, operationId) as Promise<Account>,
  update: (id: string, draft: AccountUpdateDraft, operationId?: string) =>
    ipcRenderer.invoke('accounts:update', id, draft, operationId) as Promise<Account>,
  updatePassword: (id, password, operationId) =>
    ipcRenderer.invoke('accounts:updatePassword', id, password, operationId) as Promise<Account>,
  onSetupProgress: (handler) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      operationId: string,
      phase: AccountSetupPhase
    ): void => handler(operationId, phase)
    ipcRenderer.on('accounts:setupProgress', listener)
    return () => ipcRenderer.removeListener('accounts:setupProgress', listener)
  },
  remove: (id: string) => ipcRenderer.invoke('accounts:remove', id) as Promise<void>,
  setLabel: (id: string, label: string | null) =>
    ipcRenderer.invoke('accounts:setLabel', id, label) as Promise<Account>,
  reorder: (orderedIds: string[]) =>
    ipcRenderer.invoke('accounts:reorder', orderedIds) as Promise<Account[]>
}

const messages: MessagesApi = {
  list: (query: MessagesQuery) => ipcRenderer.invoke('messages:list', query) as Promise<Message[]>,
  get: (accountId: string, uid: number, folder: MessageFolder = 'inbox') =>
    ipcRenderer.invoke('messages:get', accountId, uid, folder) as Promise<MessageWithBody | null>,
  setSeen: (
    accountId: string,
    uid: number,
    seen: boolean,
    folder: MessageFolder = 'inbox',
    background = false
  ) =>
    ipcRenderer.invoke(
      'messages:setSeen',
      accountId,
      uid,
      seen,
      folder,
      background
    ) as Promise<void>,
  setFlagged: (accountId: string, uid: number, flagged: boolean) =>
    ipcRenderer.invoke('messages:setFlagged', accountId, uid, flagged) as Promise<void>,
  setCategory: (accountId: string, uid: number, categoryId: string | null) =>
    ipcRenderer.invoke('messages:setCategory', accountId, uid, categoryId) as Promise<void>,
  archive: (entries: { accountId: string; uid: number }[]) =>
    ipcRenderer.invoke('messages:archive', entries) as Promise<PendingArchiveBatch>,
  unarchive: (entries: { accountId: string; uid: number }[]) =>
    ipcRenderer.invoke('messages:unarchive', entries) as Promise<PendingArchiveBatch>,
  complete: (entries: { accountId: string; uid: number }[]) =>
    ipcRenderer.invoke('messages:complete', entries) as Promise<CompletedBatch>,
  uncomplete: (entries: { accountId: string; uid: number }[]) =>
    ipcRenderer.invoke('messages:uncomplete', entries) as Promise<CompletedBatch>,
  cancelPendingBatch: (batchId: number) =>
    ipcRenderer.invoke('messages:cancelPendingBatch', batchId) as Promise<void>,
  listPendingBatches: () =>
    ipcRenderer.invoke('messages:listPendingBatches') as Promise<PendingArchiveBatch[]>,
  send: (draft: EmailDraft) => ipcRenderer.invoke('messages:send', draft) as Promise<void>,
  counts: () => ipcRenderer.invoke('messages:counts') as Promise<MessageCounts>,
  setNeedsReply: (accountId: string, uid: number, needsReply: boolean) =>
    ipcRenderer.invoke('messages:setNeedsReply', accountId, uid, needsReply) as Promise<void>,
  setPriority: (accountId: string, uid: number, priority: AiPriority | null) =>
    ipcRenderer.invoke('messages:setPriority', accountId, uid, priority) as Promise<void>,
  onChanged: (handler: (change: MessagesChange) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: MessagesChange = {}): void =>
      handler(change)
    ipcRenderer.on('messages:changed', listener)
    return () => {
      ipcRenderer.removeListener('messages:changed', listener)
    }
  },
  onMoveFailed: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, failure: MailMoveFailure): void =>
      handler(failure)
    ipcRenderer.on('messages:moveFailed', listener)
    return () => ipcRenderer.removeListener('messages:moveFailed', listener)
  }
}

const mailboxes: MailboxesApi = {
  list: () => ipcRenderer.invoke('mailboxes:list') as Promise<Mailbox[]>,
  sync: (accountId, path) => ipcRenderer.invoke('mailboxes:sync', accountId, path) as Promise<void>
}

const sync: SyncApi = {
  trigger: (accountId?: string) => ipcRenderer.invoke('sync:trigger', accountId) as Promise<void>,
  fetchAll: (request?: MailFetchRequest) =>
    ipcRenderer.invoke('sync:fetchAll', request) as Promise<FetchSummary>,
  getState: () => ipcRenderer.invoke('sync:getState') as Promise<MailSyncSnapshot>,
  onState: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: MailSyncSnapshot): void =>
      handler(snapshot)
    ipcRenderer.on('sync:state', listener)
    return () => ipcRenderer.removeListener('sync:state', listener)
  }
}

const ai: AiApi = {
  categorize: (accountId: string, uid: number) =>
    ipcRenderer.invoke('ai:categorize', accountId, uid) as Promise<CategorizationResult>,
  draftReply: (request: AiDraftReplyRequest) =>
    ipcRenderer.invoke('ai:draftReply', request) as Promise<string>,
  reanalyze: (request: AiReanalyzeRequest, operationId?: string) =>
    ipcRenderer.invoke('ai:reanalyze', request, operationId) as Promise<AiReanalyzeResult>,
  onAnalysisProgress: (handler) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      operationId: string,
      progress: AiAnalysisProgress
    ): void => handler(operationId, progress)
    ipcRenderer.on('ai:analysisProgress', listener)
    return () => ipcRenderer.removeListener('ai:analysisProgress', listener)
  },
  digest: (request: AiDigestRequest) =>
    ipcRenderer.invoke('ai:digest', request) as Promise<AiDigestResult>,
  summarizeThread: (accountId: string, uid: number) =>
    ipcRenderer.invoke('ai:summarizeThread', accountId, uid) as Promise<AiThreadSummary>,
  rewrite: (request: AiRewriteRequest) =>
    ipcRenderer.invoke('ai:rewrite', request) as Promise<AiRewriteResult>
}

const contacts: ContactsApi = {
  search: (query: ContactsQuery) =>
    ipcRenderer.invoke('contacts:search', query) as Promise<Contact[]>,
  macState: () => ipcRenderer.invoke('contacts:macState') as Promise<MacContactsState>,
  macRequestAccess: () =>
    ipcRenderer.invoke('contacts:macRequestAccess') as Promise<MacContactsStatus>,
  macImport: () => ipcRenderer.invoke('contacts:macImport') as Promise<MacContactsImportResult>,
  macDisconnect: () => ipcRenderer.invoke('contacts:macDisconnect') as Promise<MacContactsState>
}

const deviceSync: DeviceSyncApi = {
  get: () => ipcRenderer.invoke('deviceSync:get') as Promise<DeviceSyncConfig>,
  test: (setup: DeviceSyncSetup) => ipcRenderer.invoke('deviceSync:test', setup) as Promise<void>,
  configure: (setup: DeviceSyncSetup) =>
    ipcRenderer.invoke('deviceSync:configure', setup) as Promise<DeviceSyncConfig>,
  disconnect: () => ipcRenderer.invoke('deviceSync:disconnect') as Promise<DeviceSyncConfig>,
  syncNow: () => ipcRenderer.invoke('deviceSync:syncNow') as Promise<DeviceSyncConfig>,
  setListenOnly: (enabled: boolean) =>
    ipcRenderer.invoke('deviceSync:setListenOnly', enabled) as Promise<DeviceSyncConfig>,
  setDeviceName: (name: string) =>
    ipcRenderer.invoke('deviceSync:setDeviceName', name) as Promise<DeviceSyncConfig>,
  pickFolder: () => ipcRenderer.invoke('deviceSync:pickFolder') as Promise<string | null>,
  onChanged: (handler: (config: DeviceSyncConfig) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, config: DeviceSyncConfig): void =>
      handler(config)
    ipcRenderer.on('deviceSync:changed', listener)
    return () => {
      ipcRenderer.removeListener('deviceSync:changed', listener)
    }
  }
}

const permissions: PermissionsApi = {
  getSnapshot: () => ipcRenderer.invoke('permissions:getSnapshot'),
  respond: (id, decision) => ipcRenderer.invoke('permissions:respond', id, decision),
  openSettings: (kind) => ipcRenderer.invoke('permissions:openSettings', kind),
  onChanged: (handler) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      snapshot: Awaited<ReturnType<PermissionsApi['getSnapshot']>>
    ): void => handler(snapshot)
    ipcRenderer.on('permissions:changed', listener)
    return () => {
      ipcRenderer.removeListener('permissions:changed', listener)
    }
  }
}

const appApi: AppApi = {
  info: () => ipcRenderer.invoke('app:info') as Promise<AppInfo>,
  locale: () => ipcRenderer.invoke('app:locale') as Promise<string>,
  getAccentColor: () => ipcRenderer.invoke('app:getAccentColor') as Promise<string | null>,
  getSystemColorScheme: () =>
    ipcRenderer.invoke('app:getSystemColorScheme') as Promise<'dark' | 'light'>,
  onSystemColorSchemeChanged: (handler: (scheme: 'dark' | 'light') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, scheme: 'dark' | 'light'): void =>
      handler(scheme)
    ipcRenderer.on('app:systemColorSchemeChanged', listener)
    return () => {
      ipcRenderer.removeListener('app:systemColorSchemeChanged', listener)
    }
  },
  onAccentColorChanged: (handler: (color: string | null) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, color: string | null): void =>
      handler(color)
    ipcRenderer.on('app:accentColorChanged', listener)
    return () => {
      ipcRenderer.removeListener('app:accentColorChanged', listener)
    }
  },
  getUpdateState: () => ipcRenderer.invoke('app:getUpdateState') as Promise<UpdateState>,
  checkForUpdates: () => ipcRenderer.invoke('app:checkForUpdates') as Promise<UpdateState>,
  quitAndInstall: () => ipcRenderer.invoke('app:quitAndInstall') as Promise<void>,
  openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url) as Promise<void>,
  copyText: (text: string) => ipcRenderer.invoke('app:copyText', text) as Promise<void>,
  exportLogs: (operationId) =>
    ipcRenderer.invoke('app:exportLogs', operationId) as Promise<ExportLogsResult>,
  onLogsWriting: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, operationId: string): void =>
      handler(operationId)
    ipcRenderer.on('app:logsWriting', listener)
    return () => ipcRenderer.removeListener('app:logsWriting', listener)
  },
  onUpdateState: (handler: (state: UpdateState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: UpdateState): void => handler(state)
    ipcRenderer.on('app:updateState', listener)
    return () => {
      ipcRenderer.removeListener('app:updateState', listener)
    }
  },
  onNavigate: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, target: AppNavigation): void =>
      handler(target)
    ipcRenderer.on('app:navigate', listener)
    return () => {
      ipcRenderer.removeListener('app:navigate', listener)
    }
  },
  onPreferencesChanged: (handler) => {
    const listener = (): void => handler()
    ipcRenderer.on('app:preferencesChanged', listener)
    return () => {
      ipcRenderer.removeListener('app:preferencesChanged', listener)
    }
  }
}

const menuBar: MenuBarApi = {
  open: (target) => ipcRenderer.invoke('menuBar:open', target) as Promise<void>,
  compose: () => ipcRenderer.invoke('menuBar:compose') as Promise<void>,
  hide: () => ipcRenderer.invoke('menuBar:hide') as Promise<void>,
  quit: () => ipcRenderer.invoke('menuBar:quit') as Promise<void>
}

const smartBoards: SmartBoardsApi = {
  settings: () => ipcRenderer.invoke('smartBoards:settings'),
  overview: () => ipcRenderer.invoke('smartBoards:overview'),
  setEnabled: (board, enabled) => ipcRenderer.invoke('smartBoards:setEnabled', board, enabled),
  view: (board, acknowledge) => ipcRenderer.invoke('smartBoards:view', board, acknowledge),
  generate: (request) => ipcRenderer.invoke('smartBoards:generate', request),
  apply: (token) => ipcRenderer.invoke('smartBoards:apply', token),
  duplicate: (board) => ipcRenderer.invoke('smartBoards:duplicate', board),
  remove: (board) => ipcRenderer.invoke('smartBoards:remove', board),
  reorder: (orderedIds) => ipcRenderer.invoke('smartBoards:reorder', orderedIds),
  resetDefault: (board) => ipcRenderer.invoke('smartBoards:resetDefault', board),
  complete: (board, refs) => ipcRenderer.invoke('smartBoards:complete', board, refs),
  acknowledgeNewArrivals: (board) =>
    ipcRenderer.invoke('smartBoards:acknowledgeNewArrivals', board),
  undo: (board, batch) => ipcRenderer.invoke('smartBoards:undo', board, batch),
  suppress: (board, refs) => ipcRenderer.invoke('smartBoards:suppress', board, refs),
  unsuppress: (board, batch) => ipcRenderer.invoke('smartBoards:unsuppress', board, batch),
  onChanged: (handler) => {
    const listener = (): void => handler()
    ipcRenderer.on('smartBoards:changed', listener)
    return () => ipcRenderer.removeListener('smartBoards:changed', listener)
  }
}

const mcp: McpApi = {
  getSnapshot: () => ipcRenderer.invoke('mcp:getSnapshot'),
  setEnabled: (enabled) => ipcRenderer.invoke('mcp:setEnabled', enabled),
  setPaused: (paused) => ipcRenderer.invoke('mcp:setPaused', paused),
  testConnection: () => ipcRenderer.invoke('mcp:testConnection'),
  createClient: (input) => ipcRenderer.invoke('mcp:createClient', input),
  updateClient: (input) => ipcRenderer.invoke('mcp:updateClient', input),
  approveClient: (id) => ipcRenderer.invoke('mcp:approveClient', id),
  revokeClient: (id) => ipcRenderer.invoke('mcp:revokeClient', id),
  rotateClient: (id) => ipcRenderer.invoke('mcp:rotateClient', id),
  deleteClient: (id) => ipcRenderer.invoke('mcp:deleteClient', id),
  respondApproval: (id, decision, selectedItemIds) =>
    ipcRenderer.invoke('mcp:respondApproval', id, decision, selectedItemIds),
  undo: (undoId) => ipcRenderer.invoke('mcp:undo', undoId),
  controlTask: (id, action) => ipcRenderer.invoke('mcp:controlTask', id, action),
  clearActivity: () => ipcRenderer.invoke('mcp:clearActivity'),
  openTarget: (target) => ipcRenderer.invoke('mcp:openTarget', target),
  listAccounts: () => ipcRenderer.invoke('mcp:listAccounts'),
  listFolderOptions: (accountId) => ipcRenderer.invoke('mcp:listFolderOptions', accountId),
  listDrafts: () => ipcRenderer.invoke('mcp:listDrafts'),
  updateDraftFromUi: (id, expectedRevision, patch) =>
    ipcRenderer.invoke('mcp:updateDraftFromUi', id, expectedRevision, patch),
  sendDraftFromUi: (id, expectedRevision) =>
    ipcRenderer.invoke('mcp:sendDraftFromUi', id, expectedRevision),
  listRules: () => ipcRenderer.invoke('mcp:listRules'),
  manageRuleFromUi: (input) => ipcRenderer.invoke('mcp:manageRuleFromUi', input),
  listPanelProposals: () => ipcRenderer.invoke('mcp:listPanelProposals'),
  respondPanelProposal: (id, decision) =>
    ipcRenderer.invoke('mcp:respondPanelProposal', id, decision),
  refresh: () => ipcRenderer.invoke('mcp:refresh'),
  onChanged: (handler) => {
    const listener = (_event: unknown, snapshot: Parameters<typeof handler>[0]): void =>
      handler(snapshot)
    ipcRenderer.on('mcp:changed', listener)
    return () => ipcRenderer.removeListener('mcp:changed', listener)
  }
}

const api = {
  settings,
  accounts,
  mailboxes,
  messages,
  sync,
  ai,
  contacts,
  deviceSync,
  permissions,
  menuBar,
  smartBoards,
  mcp,
  app: appApi
}

try {
  contextBridge.exposeInMainWorld('electron', electronAPI)
  contextBridge.exposeInMainWorld('api', api)
} catch (error) {
  console.error(error)
}
