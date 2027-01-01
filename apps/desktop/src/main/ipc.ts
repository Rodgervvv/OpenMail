import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  shell,
  systemPreferences
} from 'electron'
import type { UiLanguage } from '../shared/i18n'
import { effectiveLanguage, i18nError, translate } from '../shared/i18n'
import type { McpApprovalDecision } from '../shared/mcp'
import type { PermissionPromptDecision, PermissionSettingsTarget } from '../shared/permissions'
import {
  type AccountDraft,
  type AccountSetupPhase,
  type AccountUpdateDraft,
  type AiApiConfig,
  type AiApiCredentials,
  type AiApiTestResult,
  type AiDigestRequest,
  type AiDigestResult,
  type AiDraftReplyRequest,
  type AiFeatureToggles,
  type AiPriority,
  type AiReanalyzeRequest,
  type AiReanalyzeResult,
  type AiReplyPreferences,
  type AiRewriteRequest,
  type AiRewriteResult,
  type AiThreadSummary,
  type AppIconStyle,
  type AppInfo,
  accountSyncFloorMs,
  type Category,
  type CategoryAction,
  type CategoryCountMode,
  type ContactsQuery,
  type DeviceSyncSetup,
  type EmailDraft,
  type ExportLogsResult,
  type MailFetchRequest,
  type MenuBarSettings,
  type MessageFolder,
  type MessagesQuery,
  type SenderGroupingConfig,
  type SummaryLanguage,
  type ThemePreference,
  type WindowStyle
} from '../shared/settings'
import { validateAndAddAccount } from './account-add'
import * as accounts from './accounts-store'
import { saveAiApiAfterProbe } from './ai-api-save'
import { cancelPendingAiWork, reanalyze } from './ai-auto'
import { categorizeMessage } from './ai-categorize'
import { getConfiguredAiClient, testAiApi } from './ai-client'
import { digestBucket, rewriteText, summarizeThread } from './ai-digest'
import { draftReply } from './ai-draft-reply'
import { listModels } from './ai-models'
import { applyAppIcon } from './app-icon'
import { checkForUpdatesManually, getUpdateState, quitAndInstallUpdate } from './auto-updater'
import * as contacts from './contacts-store'
import {
  connectDeviceSync,
  disconnectDeviceSyncAndClear,
  getDeviceSyncStatus,
  renameDevice,
  requestDeviceSyncSoon,
  setListenOnly,
  showSyncFolderDialog,
  syncDeviceNow,
  testDeviceSyncSetup
} from './device-sync'
import { setMessageFlagged, setMessageSeen, syncNativeMailbox } from './imap-sync'
import { testImapAuth } from './imap-test'
import { getLogFilePath, readLogFiles } from './logger'
import * as macContacts from './mac-contacts'
import {
  approveMcpClient,
  broadcastSnapshot,
  clearMcpActivity,
  createMcpClient,
  deleteMcpClient,
  getMcpSnapshot,
  mcpUiControlTask,
  mcpUiListAccounts,
  mcpUiListDrafts,
  mcpUiListFolderOptions,
  mcpUiListPanelProposals,
  mcpUiListRules,
  mcpUiManageRule,
  mcpUiRespondPanelProposal,
  mcpUiSendDraft,
  mcpUiUpdateDraft,
  openMcpTarget,
  respondMcpApproval,
  revokeMcpClient,
  rotateMcpClient,
  setMcpEnabled,
  setMcpPaused,
  testMcpConnection,
  undoMcpFromUi,
  updateMcpClient
} from './mcp-service'
import {
  applyMenuBarSettings,
  composeFromMenuBar,
  hideMenuBarPopover,
  isMenuBarWindow,
  openMenuBarTarget,
  refreshMenuBarLanguage
} from './menu-bar'
import * as messages from './messages-store'
import * as mailboxes from './native-mailbox-store'
import * as pendingArchive from './pending-archive'
import {
  getPermissionSnapshot,
  isPermissionDeniedError,
  openPermissionSettings,
  respondToPermission,
  runAsBackground,
  withOneTimePermission
} from './permission-gate'
import * as store from './settings-store'
import { registerSmartBoardIpc } from './smart-boards'
import { sendDraft, testSmtpAuth } from './smtp-send'
import {
  fetchAllNow,
  forgetMailSyncAccount,
  getMailSyncState,
  notifyChanged,
  refreshMailCredentials,
  reloadInterval,
  reloadRealtimeSync,
  renameMailSyncAccount,
  restoreMailSyncAccount,
  triggerSync
} from './sync-scheduler'
import { resolveVerification } from './verification'
import { applyThemeSource, applyWindowStyle, systemAccentColor } from './window-style'

const GITHUB_HOMEPAGE = 'https://github.com/Rodgervvv/OpenMail'

/**
 * Resolve the app version from the bundled package.json. `app.getVersion()`
 * is unreliable in dev (returns the Electron version when the main script
 * sits under `out/`), so we read the source of truth directly.
 */
function readPackageVersion(): string {
  try {
    const pkgPath = app.isPackaged
      ? join(app.getAppPath(), 'package.json')
      : join(__dirname, '../../package.json')
    const raw = readFileSync(pkgPath, 'utf8')
    const parsed = JSON.parse(raw) as { version?: string }
    if (typeof parsed.version === 'string') return parsed.version
  } catch {
    // fall through to Electron's best-effort
  }
  return app.getVersion()
}

async function buildLogBundle(): Promise<string> {
  const version = readPackageVersion()
  const settings = await store.getUiSettings().catch(() => null)
  const accountList = await accounts.list().catch(() => [])
  const providerCounts = accountList.reduce<Record<string, number>>((acc, a) => {
    acc[a.provider] = (acc[a.provider] ?? 0) + 1
    return acc
  }, {})
  const lines: string[] = []
  lines.push('OpenMail — log export')
  lines.push(`Generated: ${new Date().toISOString()}`)
  lines.push('')
  lines.push('## App')
  lines.push(`Version: ${version}`)
  lines.push(`Packaged: ${app.isPackaged}`)
  lines.push(`Locale: ${app.getLocale()}`)
  lines.push('')
  lines.push('## System')
  lines.push(`Platform: ${process.platform} (${process.arch})`)
  lines.push(`OS release: ${process.getSystemVersion?.() ?? 'n/a'}`)
  lines.push(`Electron: ${process.versions.electron}`)
  lines.push(`Chrome: ${process.versions.chrome}`)
  lines.push(`Node: ${process.versions.node}`)
  lines.push(`V8: ${process.versions.v8}`)
  lines.push('')
  lines.push('## Configuration')
  lines.push(`Accounts: ${accountList.length} (${JSON.stringify(providerCounts)})`)
  if (settings) {
    lines.push(
      `AI endpoint: ${settings.aiApi ? `${settings.aiApi.protocol} ${settings.aiApi.baseUrl}` : 'none'}`
    )
    lines.push(`AI model: ${settings.aiApi?.model ?? 'none'}`)
    lines.push(`AI key on file: ${settings.hasKey ? 'yes' : 'no'}`)
    lines.push(`AI master switch: ${settings.aiEnabled ? 'on' : 'off'}`)
    lines.push(`Poll interval (min): ${settings.pollIntervalMinutes}`)
    lines.push(`Summary language: ${settings.summaryLanguage}`)
    lines.push(`Theme: ${settings.theme}`)
    lines.push(`Load remote images: ${settings.loadRemoteImages}`)
    lines.push(
      `Device sync: ${settings.deviceSync.enabled ? `${settings.deviceSync.transport ?? 'enabled'}` : 'disabled'}`
    )
    lines.push(`Categories: ${settings.categories.length}`)
    lines.push(
      `AI features: categorize=${settings.aiFeatures.categorize ? 'on' : 'off'} summarize=${settings.aiFeatures.summarize ? 'on' : 'off'} draft=${settings.aiFeatures.draftReplies ? 'on' : 'off'}`
    )
  }
  lines.push('')
  lines.push(`Log file: ${getLogFilePath()}`)
  lines.push('')
  lines.push('---')
  lines.push('')
  const logs = await readLogFiles()
  lines.push(logs || '(no log output captured yet)')
  return lines.join('\n')
}

function broadcastPreferencesChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('app:preferencesChanged')
  }
}

export function registerIpcHandlers(): void {
  registerSmartBoardIpc()
  // System chrome: forward accent-color changes to every renderer.
  systemPreferences.on('accent-color-changed', (_event, color: string) => {
    const hex = typeof color === 'string' && color.startsWith('#') ? color.slice(0, 7) : null
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('app:accentColorChanged', hex)
    }
  })

  // App metadata / updates
  ipcMain.handle(
    'app:info',
    (): AppInfo => ({
      version: readPackageVersion(),
      name: 'OpenMail',
      homepage: GITHUB_HOMEPAGE,
      author: 'Rodger'
    })
  )
  ipcMain.handle('app:locale', (): string => app.getLocale())
  ipcMain.handle('app:getAccentColor', (): string | null => systemAccentColor())
  // Electron 39's renderer `prefers-color-scheme` can lag behind the OS (issues
  // #40312 / #39942: nativeTheme reports dark, Chromium's media query stays
  // light). The main process is the source of truth for the scheme, so the
  // renderer pulls `shouldUseDarkColors` and follows `nativeTheme:updated`.
  ipcMain.handle('app:getSystemColorScheme', (): 'dark' | 'light' =>
    nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  )
  nativeTheme.on('updated', () => {
    const scheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('app:systemColorSchemeChanged', scheme)
    }
  })
  ipcMain.handle('app:getUpdateState', () => getUpdateState())
  ipcMain.handle('app:checkForUpdates', () => checkForUpdatesManually())
  ipcMain.handle('app:quitAndInstall', () => {
    quitAndInstallUpdate()
  })
  ipcMain.handle('app:openExternal', (_event, url: string) => {
    if (!/^https?:\/\//i.test(url)) throw i18nError('errors.url.unsupported')
    return shell.openExternal(url)
  })
  ipcMain.handle('app:copyText', (_event, text: string) => {
    if (typeof text !== 'string' || text.length > 10_000) return
    clipboard.writeText(text)
  })

  ipcMain.handle('permissions:getSnapshot', () => getPermissionSnapshot())
  ipcMain.handle(
    'permissions:respond',
    (_event, id: string, decision: PermissionPromptDecision) => {
      if (typeof id === 'string' && (decision === 'allow' || decision === 'deny')) {
        respondToPermission(id, decision)
      }
    }
  )
  ipcMain.handle(
    'permissions:openSettings',
    async (_event, target: PermissionSettingsTarget): Promise<void> => {
      if (target === 'contacts' || target === 'localNetwork') {
        await openPermissionSettings(target)
      }
    }
  )

  ipcMain.handle(
    'app:exportLogs',
    async (event, operationId?: string): Promise<ExportLogsResult> => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const defaultPath = join(app.getPath('downloads'), `openmail-logs-${stamp}.txt`)
      // Native dialogs need prose, not keys — resolve the user's interface
      // language here the same way the renderer does.
      const settings = await store.getUiSettings()
      const language = effectiveLanguage(settings.uiLanguage, app.getLocale())
      let result: Electron.SaveDialogReturnValue
      try {
        result = await withOneTimePermission('logs', 'logs', () =>
          dialog.showSaveDialog(win ?? undefined, {
            title: translate(language, 'native.exportLogsDialog'),
            defaultPath,
            filters: [
              { name: translate(language, 'native.logFileFilter'), extensions: ['txt', 'log'] }
            ]
          })
        )
      } catch (error) {
        if (isPermissionDeniedError(error)) return { saved: false }
        throw error
      }
      if (result.canceled || !result.filePath) return { saved: false }
      if (operationId && !event.sender.isDestroyed()) {
        event.sender.send('app:logsWriting', operationId)
      }
      const bundle = await buildLogBundle()
      await writeFile(result.filePath, bundle, 'utf8')
      shell.showItemInFolder(result.filePath)
      return { saved: true, path: result.filePath }
    }
  )

  // AI / general settings
  ipcMain.handle('settings:get', () => store.getUiSettings())

  ipcMain.handle('settings:setAiEnabled', async (_event, enabled: boolean) => {
    const next = await store.setAiEnabled(enabled === true)
    if (!next.aiEnabled) cancelPendingAiWork()
    return next
  })

  ipcMain.handle('settings:setAiApi', async (_event, credentials: AiApiCredentials) => {
    await store.assertAiEnabled()
    return saveAiApiAfterProbe(credentials, {
      getStoredApiKey: () => store.getApiKey('aiSave'),
      probe: testAiApi,
      save: store.setAiApi
    })
  })

  ipcMain.handle('settings:listModels', async (_event, config: AiApiConfig, apiKey?: string) => {
    await store.assertAiEnabled()
    // Listing is best-effort and often called before the key is saved,
    // so a fresh type-in wins over the stored key.
    const key = apiKey || (await store.getApiKey('aiTest'))
    return listModels(config, key)
  })

  ipcMain.handle(
    'settings:testAiApi',
    async (_event, credentials: AiApiCredentials): Promise<AiApiTestResult> => {
      await store.assertAiEnabled()
      const key = credentials.clearKey
        ? null
        : credentials.apiKey || (await store.getApiKey('aiTest'))
      return testAiApi(credentials, key)
    }
  )

  ipcMain.handle('settings:setSyncFromMs', async (_event, ms: number) => {
    const next = await store.setSyncFromMs(ms)
    // A new global date supersedes every account's add-time fetch window,
    // so the Settings page stays the authoritative source afterwards.
    await accounts.resetFetchWindows()
    // Apply the new sync window immediately: drops messages that fell out
    // of scope and pulls anything newly in scope.
    triggerSync().catch((err) => console.error('[sync] post-syncFrom sync failed:', err))
    return next
  })

  ipcMain.handle('settings:setPollIntervalMinutes', async (_event, minutes: number) => {
    const next = await store.setPollIntervalMinutes(minutes)
    reloadInterval().catch((err) => console.error('[sync] failed to reload interval:', err))
    return next
  })

  ipcMain.handle('settings:setLoadRemoteImages', (_event, enabled: boolean) =>
    store.setLoadRemoteImages(enabled)
  )

  ipcMain.handle(
    'settings:setCategories',
    async (
      _event,
      categories: Category[],
      uncategorizedAction: CategoryAction,
      allowUncategorized: boolean,
      uncategorizedCountMode: CategoryCountMode
    ) => {
      const next = await store.setCategories(
        categories,
        uncategorizedAction,
        allowUncategorized,
        uncategorizedCountMode
      )
      // Push the change so other devices pick it up right away. The engine
      // no-ops when sync is disabled or a round is already running.
      syncDeviceNow().catch(() => {})
      return next
    }
  )

  ipcMain.handle('settings:reorderCategories', async (_event, orderedIds: string[]) => {
    const next = await store.reorderCategories(orderedIds)
    syncDeviceNow().catch(() => {})
    return next
  })

  ipcMain.handle('settings:setTheme', async (_event, theme: ThemePreference) => {
    const next = await store.setTheme(theme)
    // Mirror the scheme onto AppKit so native menus/dialogs follow along.
    applyThemeSource(next.theme)
    broadcastPreferencesChanged()
    return next
  })

  ipcMain.handle('settings:setWindowStyle', async (_event, style: WindowStyle) => {
    const next = await store.setWindowStyle(style)
    for (const win of BrowserWindow.getAllWindows())
      if (!isMenuBarWindow(win)) applyWindowStyle(win, next.windowStyle)
    broadcastPreferencesChanged()
    return next
  })

  ipcMain.handle('settings:setIconStyle', async (_event, style: AppIconStyle) => {
    const next = await store.setIconStyle(style)
    applyAppIcon(next.iconStyle)
    broadcastPreferencesChanged()
    return next
  })

  ipcMain.handle('settings:setMenuBar', async (_event, config: MenuBarSettings) => {
    const next = await store.setMenuBar(config)
    await applyMenuBarSettings(next.menuBar)
    if (
      !next.menuBar.enabled &&
      process.platform !== 'darwin' &&
      BrowserWindow.getAllWindows().length === 0
    ) {
      app.quit()
    }
    return next
  })

  ipcMain.handle('settings:setUseSystemAccent', async (_event, enabled: boolean) => {
    const next = await store.setUseSystemAccent(enabled)
    broadcastPreferencesChanged()
    return next
  })

  ipcMain.handle('settings:setSummaryLanguage', async (_event, language: SummaryLanguage) => {
    await store.assertAiEnabled()
    const next = await store.setSummaryLanguage(language)
    requestDeviceSyncSoon()
    return next
  })

  ipcMain.handle('settings:setUiLanguage', async (_event, language: UiLanguage) => {
    const next = await store.setUiLanguage(language)
    await refreshMenuBarLanguage()
    broadcastPreferencesChanged()
    return next
  })

  ipcMain.handle(
    'settings:setAiReplyPreferences',
    async (_event, preferences: AiReplyPreferences) => {
      await store.assertAiEnabled()
      return store.setAiReplyPreferences(preferences)
    }
  )

  ipcMain.handle('settings:setAiFeatures', async (_event, features: AiFeatureToggles) => {
    await store.assertAiEnabled()
    return store.setAiFeatures(features)
  })

  ipcMain.handle('settings:setSenderGrouping', (_event, config: SenderGroupingConfig) =>
    store.setSenderGrouping(config)
  )

  ipcMain.handle('settings:getAiUsage', () => store.getAiUsage())

  ipcMain.handle('settings:resetAiUsage', async () => {
    await store.assertAiEnabled()
    return store.resetAiUsage()
  })

  // Resident menu bar / tray
  ipcMain.handle('menuBar:open', (_event, target?: unknown) => openMenuBarTarget(target))
  ipcMain.handle('menuBar:compose', () => composeFromMenuBar())
  ipcMain.handle('menuBar:hide', () => hideMenuBarPopover())
  ipcMain.handle('menuBar:quit', () => {
    app.quit()
  })

  // Cross-device sync
  ipcMain.handle('deviceSync:get', () => getDeviceSyncStatus())

  ipcMain.handle('deviceSync:test', async (_event, setup: DeviceSyncSetup) => {
    await testDeviceSyncSetup(setup)
  })

  ipcMain.handle('deviceSync:configure', async (_event, setup: DeviceSyncSetup) => {
    await connectDeviceSync(setup)
    notifyChanged()
    return getDeviceSyncStatus()
  })

  ipcMain.handle('deviceSync:disconnect', async () => {
    const result = await disconnectDeviceSyncAndClear()
    return result
  })

  ipcMain.handle('deviceSync:syncNow', async () => {
    await syncDeviceNow()
    notifyChanged()
    return getDeviceSyncStatus()
  })

  ipcMain.handle('deviceSync:setListenOnly', async (_event, enabled: boolean) => {
    return setListenOnly(enabled)
  })

  ipcMain.handle('deviceSync:setDeviceName', async (_event, name: string) => {
    return renameDevice(name)
  })

  ipcMain.handle('deviceSync:pickFolder', async () => showSyncFolderDialog())

  // Email accounts
  ipcMain.handle('accounts:list', () => accounts.list())

  // The draft carries both servers, so a test checks both directions: the
  // account is only usable if mail can be fetched *and* sent.
  ipcMain.handle('accounts:test', async (_event, draft: AccountDraft) => {
    await testImapAuth(draft)
    await testSmtpAuth(draft)
  })

  ipcMain.handle('accounts:add', async (event, draft: AccountDraft, operationId?: string) => {
    const account = await validateAndAddAccount(
      draft,
      { testImap: testImapAuth, testSmtp: testSmtpAuth, save: accounts.add },
      (phase) => {
        if (operationId && !event.sender.isDestroyed()) {
          event.sender.send('accounts:setupProgress', operationId, phase)
        }
      }
    )
    reloadRealtimeSync().catch((err) =>
      console.error(`[imap:idle] failed to start watcher for ${account.email}:`, err)
    )
    // Kick off a first sync for the new account.
    triggerSync(account.id).catch((err) =>
      console.error(`[sync] initial sync for ${account.email} failed:`, err)
    )
    return account
  })

  ipcMain.handle(
    'accounts:update',
    async (event, id: string, draft: AccountUpdateDraft, operationId?: string) => {
      const current = (await accounts.list()).find((item) => item.id === id)
      if (!current) throw i18nError('errors.account.notFound')
      const password = draft.password || (await accounts.getPassword(id))
      if (!password) throw i18nError('errors.account.noPassword', { email: current.email })
      const validationDraft: AccountDraft = {
        ...draft,
        password,
        fetchWindow: draft.fetchWindow ?? undefined
      }
      const updated = await validateAndAddAccount(
        validationDraft,
        {
          testImap: testImapAuth,
          testSmtp: testSmtpAuth,
          save: (testedDraft) =>
            accounts.update(id, {
              ...draft,
              password: draft.password ? testedDraft.password : undefined
            })
        },
        (phase) => {
          if (operationId && !event.sender.isDestroyed()) {
            event.sender.send('accounts:setupProgress', operationId, phase)
          }
        }
      )
      renameMailSyncAccount(updated)
      void refreshMailCredentials(id).catch((err) =>
        console.error(`[sync] failed to refresh updated account ${updated.email}:`, err)
      )
      notifyChanged(id)
      return updated
    }
  )

  ipcMain.handle(
    'accounts:updatePassword',
    async (event, id: string, password: string, operationId?: string) => {
      const account = (await accounts.list()).find((item) => item.id === id)
      if (!account) throw i18nError('errors.account.notFound')
      const progress = (phase: AccountSetupPhase): void => {
        if (operationId && !event.sender.isDestroyed()) {
          event.sender.send('accounts:setupProgress', operationId, phase)
        }
      }
      const updated = await validateAndAddAccount(
        {
          provider: account.provider,
          email: account.email,
          username: account.username,
          imap: account.imap,
          smtp: account.smtp,
          password
        },
        {
          testImap: testImapAuth,
          testSmtp: testSmtpAuth,
          save: (draft) => accounts.updatePassword(id, draft.password)
        },
        progress
      )
      void refreshMailCredentials(id).catch((err) =>
        console.error('[sync] refresh account failed:', err)
      )
      return updated
    }
  )

  ipcMain.handle('accounts:remove', async (_event, id: string) => {
    forgetMailSyncAccount(id)
    try {
      await accounts.remove(id)
    } catch (error) {
      restoreMailSyncAccount(id)
      reloadRealtimeSync().catch((err) =>
        console.error(`[imap:idle] failed to restore watcher after remove ${id}:`, err)
      )
      throw error
    }
    reloadRealtimeSync().catch((err) =>
      console.error(`[imap:idle] failed to reload watchers after remove ${id}:`, err)
    )
    notifyChanged(id)
  })

  ipcMain.handle('accounts:setLabel', async (_event, id: string, label: string | null) => {
    const account = await accounts.setLabel(id, label)
    renameMailSyncAccount(account)
    return account
  })

  ipcMain.handle('accounts:reorder', (_event, orderedIds: string[]) => accounts.reorder(orderedIds))

  ipcMain.handle('mailboxes:list', () => mailboxes.listMailboxes())

  ipcMain.handle('mailboxes:sync', async (_event, accountId: string, path: string) => {
    const account = (await accounts.list()).find((item) => item.id === accountId)
    if (!account) throw i18nError('errors.account.notFound')
    const floor = accountSyncFloorMs(account, await store.getSyncFromMs())
    await syncNativeMailbox(account, path, floor)
    notifyChanged(accountId)
  })

  // Messages
  ipcMain.handle('messages:list', (_event, query: MessagesQuery) => messages.listMessages(query))

  ipcMain.handle('messages:counts', () => messages.getCounts())

  ipcMain.handle(
    'messages:get',
    (_event, accountId: string, uid: number, folder: MessageFolder = 'inbox') =>
      messages.getMessage(accountId, uid, folder)
  )

  ipcMain.handle(
    'messages:setSeen',
    async (
      _event,
      accountId: string,
      uid: number,
      seen: boolean,
      folder: MessageFolder = 'inbox',
      background = false
    ) => {
      messages.setSeenLocal(accountId, uid, seen, folder)
      notifyChanged(accountId)
      // Sent and drafts are read-only server copies in this app; only INBOX
      // has a mark-read round-trip.
      if (folder !== 'inbox') return
      const list = await accounts.list()
      const account = list.find((a) => a.id === accountId)
      if (!account) return
      const update = () => setMessageSeen(account, uid, seen)
      ;(background ? runAsBackground(update) : update()).catch((err) =>
        console.error(`[imap] setSeen uid=${uid} failed:`, err)
      )
    }
  )

  ipcMain.handle(
    'messages:setFlagged',
    async (_event, accountId: string, uid: number, flagged: boolean) => {
      messages.setFlaggedLocal(accountId, uid, flagged)
      notifyChanged(accountId)
      const list = await accounts.list()
      const account = list.find((a) => a.id === accountId)
      if (!account) return
      setMessageFlagged(account, uid, flagged).catch((err) =>
        console.error(`[imap] setFlagged uid=${uid} failed:`, err)
      )
    }
  )

  ipcMain.handle(
    'messages:setCategory',
    (_event, accountId: string, uid: number, categoryId: string | null) => {
      messages.setCategory(accountId, uid, categoryId)
      notifyChanged(accountId)
      // Propagate the manual re-tag to other devices.
      requestDeviceSyncSoon()
    }
  )

  ipcMain.handle('messages:archive', (_event, entries: { accountId: string; uid: number }[]) =>
    pendingArchive.enqueue(entries, 'archive')
  )

  ipcMain.handle('messages:unarchive', (_event, entries: { accountId: string; uid: number }[]) =>
    pendingArchive.enqueue(entries, 'unarchive')
  )

  ipcMain.handle('messages:complete', (_event, entries: { accountId: string; uid: number }[]) => {
    const batch = messages.completeMessages(entries)
    notifyChanged()
    return batch
  })

  ipcMain.handle('messages:uncomplete', (_event, entries: { accountId: string; uid: number }[]) => {
    const batch = messages.uncompleteMessages(entries)
    notifyChanged()
    return batch
  })

  ipcMain.handle('messages:cancelPendingBatch', (_event, batchId: number) =>
    pendingArchive.cancel(batchId)
  )

  ipcMain.handle('messages:listPendingBatches', () => pendingArchive.list())

  ipcMain.handle('messages:send', async (_event, draft: EmailDraft) => {
    const list = await accounts.list()
    const account = list.find((a) => a.id === draft.accountId)
    if (!account) throw i18nError('errors.account.notFound')
    await sendDraft(account, draft)
  })

  // Contacts (derived address book)
  ipcMain.handle('contacts:search', (_event, query: ContactsQuery) =>
    contacts.searchContacts(query)
  )

  // macOS Contacts integration — pulls the user's address book via
  // CNContactStore and lets the autocomplete override derived names with
  // whatever the user has locally.
  ipcMain.handle('contacts:macState', () => ({
    status: macContacts.getAuthStatus(),
    storedAddresses: macContacts.countStored(),
    lastImportedAt: macContacts.lastImportedAt()
  }))

  ipcMain.handle('contacts:macRequestAccess', () => macContacts.requestAccess())

  ipcMain.handle('contacts:macImport', () => macContacts.importAll())

  ipcMain.handle('contacts:macDisconnect', () => {
    macContacts.clearAll()
    return {
      status: macContacts.getAuthStatus(),
      storedAddresses: 0,
      lastImportedAt: null
    }
  })

  // Sync
  ipcMain.handle('sync:trigger', (_event, accountId?: string) => triggerSync(accountId))
  ipcMain.handle('sync:fetchAll', (_event, request?: MailFetchRequest) => fetchAllNow(request))
  ipcMain.handle('sync:getState', () => getMailSyncState())

  // AI
  ipcMain.handle('ai:categorize', async (_event, accountId: string, uid: number) => {
    await store.assertAiEnabled()
    const settings = await store.getUiSettings()
    const ai = await getConfiguredAiClient()
    const message = messages.getMessage(accountId, uid)
    if (!message) {
      throw i18nError('errors.message.notFound')
    }
    const result = await categorizeMessage({
      message,
      categories: settings.categories,
      allowUncategorized: settings.allowUncategorized,
      model: ai.model,
      summaryLanguage: settings.summaryLanguage,
      includeSummary: settings.aiFeatures.summarize,
      includeVerdict: true
    })
    store.recordAiUsage('categorize', result.usage).catch(() => {})
    const verification = resolveVerification(
      message.subject,
      message.bodyText || message.bodyHtml || message.snippet,
      result.isVerification
    )
    messages.setCategory(accountId, uid, result.categoryId)
    messages.clearAiPriority(accountId, uid)
    messages.setAiMeta(accountId, uid, {
      priority: verification.isVerification ? null : result.priority,
      needsReply: result.needsReply
    })
    messages.setVerification(
      accountId,
      uid,
      verification.isVerification,
      verification.verificationCode
    )
    if (settings.aiFeatures.summarize) messages.setAiSummary(accountId, uid, result.summary)
    notifyChanged(accountId)
    requestDeviceSyncSoon()
    return result
  })

  ipcMain.handle(
    'ai:reanalyze',
    async (
      event,
      request: AiReanalyzeRequest,
      operationId?: string
    ): Promise<AiReanalyzeResult> => {
      return reanalyze(request, (progress) => {
        if (operationId && !event.sender.isDestroyed()) {
          event.sender.send('ai:analysisProgress', operationId, progress)
        }
      })
    }
  )

  // --- On-demand reading helpers -------------------------------------------
  // All three are explicit user actions, so they read the current toggles and
  // fail loudly (localized) rather than silently skipping like the background
  // pass does.

  ipcMain.handle('ai:digest', async (_event, request: AiDigestRequest): Promise<AiDigestResult> => {
    await store.assertAiEnabled()
    const settings = await store.getUiSettings()
    if (!settings.aiFeatures.digest) throw i18nError('errors.ai.digestDisabled')
    const ai = await getConfiguredAiClient()
    const previews = messages.listMessagePreviewsForAi(request.query, 25)
    if (previews.length === 0) {
      return { points: [], covered: 0, generatedAt: Date.now() }
    }
    const bucketKey = messages.digestBucketKey(request.query)
    const category = request.query.categoryId
      ? (settings.categories.find((c) => c.id === request.query.categoryId)?.name ?? null)
      : null
    const accountEmail = request.query.accountId
      ? ((await accounts.list()).find((a) => a.id === request.query.accountId)?.email ?? null)
      : null
    const result = await digestBucket({
      bucketLabel: messages.describeBucket(request.query, {
        category,
        other: 'Uncategorized',
        inbox: 'All inboxes',
        account: accountEmail,
        verification: 'Verification codes'
      }),
      previews,
      summaryLanguage: settings.summaryLanguage,
      model: ai.model
    })
    messages.writeCachedDigest(bucketKey, result)
    return result
  })

  ipcMain.handle(
    'ai:summarizeThread',
    async (_event, accountId: string, uid: number): Promise<AiThreadSummary> => {
      await store.assertAiEnabled()
      const settings = await store.getUiSettings()
      if (!settings.aiFeatures.threadSummary) throw i18nError('errors.ai.threadDisabled')
      const ai = await getConfiguredAiClient()
      const anchor = messages.getMessage(accountId, uid)
      if (!anchor) throw i18nError('errors.message.notFound')
      const threadKey = anchor.threadKey ?? anchor.messageId
      if (!threadKey) throw i18nError('errors.ai.noThread')
      const threadBodies = messages.listThreadBodies(threadKey, 20)
      const summary = await summarizeThread({
        threadKey,
        subject: anchor.subject,
        messages: threadBodies,
        summaryLanguage: settings.summaryLanguage,
        model: ai.model
      })
      messages.writeCachedThreadSummary(threadKey, summary)
      return summary
    }
  )

  ipcMain.handle(
    'ai:rewrite',
    async (_event, request: AiRewriteRequest): Promise<AiRewriteResult> => {
      await store.assertAiEnabled()
      const settings = await store.getUiSettings()
      if (!settings.aiFeatures.rewrite) throw i18nError('errors.ai.rewriteDisabled')
      const ai = await getConfiguredAiClient()
      return rewriteText({
        mode: request.mode,
        text: request.text,
        context: request.context,
        model: ai.model
      })
    }
  )

  ipcMain.handle('ai:draftReply', async (_event, request: AiDraftReplyRequest) => {
    await store.assertAiEnabled()
    const settings = await store.getUiSettings()
    if (!settings.aiFeatures.draftReplies) throw i18nError('errors.ai.draftDisabled')
    const ai = await getConfiguredAiClient()
    const source = request.source
      ? messages.getMessage(request.source.accountId, request.source.uid)
      : null
    return draftReply(
      {
        source,
        userPrompt: request.userPrompt,
        mode: request.mode,
        from: request.from,
        existingBodyText: request.existingBodyText,
        preferences: settings.aiReplyPreferences
      },
      ai.model
    )
  })

  ipcMain.handle(
    'messages:setNeedsReply',
    (_event, accountId: string, uid: number, needsReply: boolean) => {
      messages.setNeedsReplyLocal(accountId, uid, needsReply)
      notifyChanged(accountId)
      requestDeviceSyncSoon()
    }
  )

  ipcMain.handle(
    'messages:setPriority',
    (_event, accountId: string, uid: number, priority: AiPriority | null) => {
      const message = messages.getMessage(accountId, uid)
      if (!message) {
        throw i18nError('errors.message.notFound')
      }
      if (message.isVerification && priority === 'high') {
        messages.setVerification(accountId, uid, true, message.verificationCode)
        messages.clearAiPriority(accountId, uid)
        notifyChanged(accountId)
        requestDeviceSyncSoon()
        return
      }
      messages.setAiMeta(accountId, uid, {
        priority,
        needsReply: message.aiNeedsReply
      })
      notifyChanged(accountId)
      // Carry the manual verdict to other devices so an old copy doesn't
      // resurrect it on their next sync.
      requestDeviceSyncSoon()
    }
  )
  // MCP service management (local trusted renderer UI only; remote agents never reach IPC).
  ipcMain.handle('mcp:getSnapshot', () => getMcpSnapshot())
  ipcMain.handle('mcp:refresh', () => getMcpSnapshot())
  ipcMain.handle('mcp:setEnabled', (_event, enabled: boolean) => setMcpEnabled(Boolean(enabled)))
  ipcMain.handle('mcp:setPaused', (_event, paused: boolean) => setMcpPaused(Boolean(paused)))
  ipcMain.handle('mcp:testConnection', () => testMcpConnection())
  ipcMain.handle('mcp:createClient', (_event, input: Parameters<typeof createMcpClient>[0]) =>
    createMcpClient(input)
  )
  ipcMain.handle('mcp:updateClient', (_event, input: Parameters<typeof updateMcpClient>[0]) =>
    updateMcpClient(input)
  )
  ipcMain.handle('mcp:approveClient', (_event, id: string) => approveMcpClient(String(id)))
  ipcMain.handle('mcp:revokeClient', (_event, id: string) => revokeMcpClient(String(id)))
  ipcMain.handle('mcp:rotateClient', (_event, id: string) => rotateMcpClient(String(id)))
  ipcMain.handle('mcp:deleteClient', (_event, id: string) => deleteMcpClient(String(id)))
  ipcMain.handle(
    'mcp:respondApproval',
    (_event, id: string, decision: McpApprovalDecision, selectedItemIds?: string[]) =>
      respondMcpApproval(String(id), decision, selectedItemIds)
  )
  ipcMain.handle('mcp:undo', (_event, undoId: string) => undoMcpFromUi(String(undoId)))
  ipcMain.handle('mcp:controlTask', (_event, id: string, action: 'pause' | 'resume' | 'cancel') =>
    mcpUiControlTask(String(id), action)
  )
  ipcMain.handle('mcp:clearActivity', () => clearMcpActivity())
  ipcMain.handle('mcp:openTarget', (_event, target: Parameters<typeof openMcpTarget>[0]) => {
    openMcpTarget(target)
    broadcastSnapshot()
  })
  ipcMain.handle('mcp:listAccounts', () => mcpUiListAccounts())
  ipcMain.handle('mcp:listFolderOptions', (_event, accountId: string) =>
    mcpUiListFolderOptions(String(accountId))
  )
  ipcMain.handle('mcp:listDrafts', () => mcpUiListDrafts())
  ipcMain.handle(
    'mcp:updateDraftFromUi',
    (_event, id: string, expectedRevision: number, patch: Parameters<typeof mcpUiUpdateDraft>[2]) =>
      mcpUiUpdateDraft(String(id), Number(expectedRevision), patch)
  )
  ipcMain.handle('mcp:sendDraftFromUi', (_event, id: string, expectedRevision: number) =>
    mcpUiSendDraft(String(id), Number(expectedRevision))
  )
  ipcMain.handle('mcp:listRules', () => mcpUiListRules())
  ipcMain.handle('mcp:manageRuleFromUi', (_event, input: Parameters<typeof mcpUiManageRule>[0]) =>
    mcpUiManageRule(input)
  )
  ipcMain.handle('mcp:listPanelProposals', () => mcpUiListPanelProposals())
  ipcMain.handle('mcp:respondPanelProposal', (_event, id: string, decision: 'approve' | 'reject') =>
    mcpUiRespondPanelProposal(String(id), decision === 'approve' ? 'approve' : 'reject')
  )
}
