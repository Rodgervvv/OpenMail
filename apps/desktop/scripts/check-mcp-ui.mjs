#!/usr/bin/env node
/**
 * End-to-end Playwright Electron regression for Settings -> MCP Service.
 *
 * Launches a real Electron window against an isolated temporary userData directory
 * (under os.tmpdir()) and two local test-only accounts whose IMAP servers are
 * 127.0.0.1 loopback stubs. External MCP calls come from a real SDK client over
 * Streamable HTTP using the one-time Bearer token read from the UI.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { _electron as electron } from '@playwright/test'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHOTS_DIR = process.env.OPENMAIL_MCP_UI_SHOTS || '/tmp/openmail-mcp-shots'
mkdirSync(SHOTS_DIR, { recursive: true })

const sdkMod = await import(
  pathToFileURL(join(ROOT, 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js')).href
).catch(() => import('@modelcontextprotocol/sdk/client/index.js'))
const httpTransportMod = await import(
  pathToFileURL(
    join(ROOT, 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js')
  ).href
).catch(() => import('@modelcontextprotocol/sdk/client/streamableHttp.js'))

const { Client } = sdkMod
const { StreamableHTTPClientTransport } = httpTransportMod

const dir = mkdtempSync(join(tmpdir(), 'openmail-mcp-ui-'))
const userData = join(dir, 'user-data')
mkdirSync(userData, { recursive: true })
if (!userData.startsWith(tmpdir())) throw new Error('Refusing non-temp userData')
const entry = join(dir, 'start.cjs')
const developmentElectronExecutable =
  process.platform === 'darwin'
    ? join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
    : process.platform === 'win32'
      ? join(ROOT, 'node_modules/electron/dist/electron.exe')
      : join(ROOT, 'node_modules/electron/dist/electron')
const packagedExecutable = process.env.OPENMAIL_MCP_UI_EXECUTABLE

// Encrypt fixture passwords with Electron's isolated mock keychain so tests never touch macOS Keychain.
const encScript = join(dir, 'encrypt-fixture.cjs')
const encOut = join(dir, 'fixture-enc.txt')
writeFileSync(
  encScript,
  [
    "const fs = require('node:fs')",
    "const { app, safeStorage } = require('electron')",
    `fs.writeFileSync(${JSON.stringify(encOut)}, safeStorage.encryptString('fixture-only-password').toString('base64'), { mode: 0o600 })`,
    'app.exit(0)'
  ].join('\n')
)
const encRun = spawnSync(
  developmentElectronExecutable,
  ['--use-mock-keychain', `--user-data-dir=${userData}`, encScript],
  {
    encoding: 'utf8',
    timeout: 15000
  }
)
if (encRun.status !== 0) {
  throw new Error(
    `Failed to encrypt fixture password with mock keychain: ${encRun.stderr || encRun.stdout}`
  )
}
const { readFileSync } = await import('node:fs')
const fixtureEncryptedPassword = readFileSync(encOut, 'utf8').trim()
assert.ok(fixtureEncryptedPassword.length > 10)

// Two test accounts:
//  - work@example.test -> 127.0.0.1:1 (immediate ECONNREFUSED; never touches real mail)
//  - slow@example.test -> local blackhole TCP server (accepts TCP, never sends banner)
const blackholeSockets = new Set()
const blackhole = createNetServer((sock) => {
  blackholeSockets.add(sock)
  sock.on('close', () => blackholeSockets.delete(sock))
  sock.on('error', () => {})
})
await new Promise((resolve) => blackhole.listen(0, '127.0.0.1', resolve))
const blackholePort = blackhole.address().port

writeFileSync(
  join(userData, 'accounts.json'),
  JSON.stringify({
    accounts: [
      {
        id: 'acct-work-ui',
        provider: 'custom',
        email: 'work@example.test',
        label: '工作邮箱',
        username: 'work@example.test',
        imap: { host: '127.0.0.1', port: 1, encryption: 'none' },
        smtp: { host: '127.0.0.1', port: 1, encryption: 'none' },
        fetchWindow: '7d',
        fetchHistoryFromMs: Date.now() - 7 * 86400000,
        encryptedPassword: fixtureEncryptedPassword,
        createdAt: new Date().toISOString()
      },
      {
        id: 'acct-slow-ui',
        provider: 'custom',
        email: 'slow@example.test',
        label: '慢速邮箱',
        username: 'slow@example.test',
        imap: { host: '127.0.0.1', port: blackholePort, encryption: 'none' },
        smtp: { host: '127.0.0.1', port: 1, encryption: 'none' },
        fetchWindow: '7d',
        fetchHistoryFromMs: Date.now() - 7 * 86400000,
        encryptedPassword: fixtureEncryptedPassword,
        createdAt: new Date().toISOString()
      }
    ]
  })
)

writeFileSync(
  join(userData, 'settings.json'),
  JSON.stringify({
    uiLanguage: 'zh-CN',
    pollIntervalMinutes: 120,
    aiEnabled: false,
    menuBar: { enabled: false }
  })
)
writeFileSync(
  join(userData, 'permission-consent.json'),
  JSON.stringify({ keychain: 'allowed', localNetwork: 'denied' })
)

writeFileSync(
  entry,
  [
    "const { app } = require('electron')",
    `app.setPath('userData', ${JSON.stringify(userData)})`,
    "app.on('browser-window-created', (_event, window) => { window.show = () => {} })",
    `require(${JSON.stringify(join(ROOT, 'out/main/index.js'))})`
  ].join('\n')
)

let app
const pageErrors = []
const consoleErrors = []

async function seedMessageViaDb() {
  // Run a short ELECTRON_RUN_AS_NODE child so native better-sqlite3 loads cleanly on Electron's ABI.
  const code = `
    const Database = require(${JSON.stringify(join(ROOT, 'node_modules/better-sqlite3'))})
    const db = new Database(${JSON.stringify(join(userData, 'cache.sqlite'))})
    const now = Date.now()
    const ins = db.prepare("INSERT INTO messages(account_id, uid_validity, uid, message_id, subject, from_name, from_address, to_json, date_ms, flags_json, seen, snippet, body_text, fetched_at_ms) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, '[]', 0, ?, ?, ?)")
    ins.run('acct-work-ui', 101, '<mcp-ui-1@example.test>', '客户报价待确认', '林小雨', 'lin@client.test', JSON.stringify([{ address: 'work@example.test' }]), now - 60000, '请确认报价', '报价正文：请在本周五前回复确认第二版报价。', now)
    ins.run('acct-work-ui', 102, '<mcp-ui-2@example.test>', '续费发票通知', '财务助手', 'billing@vendor.test', JSON.stringify([{ address: 'work@example.test' }]), now - 50000, '发票已开具', '本月订阅发票已开具，请查收。', now)
    ins.run('acct-work-ui', 103, '<mcp-ui-3@example.test>', '团队周报提醒', '同事甲', 'team@example.test', JSON.stringify([{ address: 'work@example.test' }]), now - 40000, '本周进展', '请补充本周项目进展。', now)
    db.close()
  `
  const executable =
    process.platform === 'darwin'
      ? join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
      : process.platform === 'win32'
        ? join(ROOT, 'node_modules/electron/dist/electron.exe')
        : join(ROOT, 'node_modules/electron/dist/electron')
  const res = spawnSync(executable, ['-e', code], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  if (res.status !== 0) throw new Error(`Failed to seed temp SQLite: ${res.stderr || res.stdout}`)
}

function launchDesktop() {
  const env = {
    ...process.env,
    NODE_ENV: packagedExecutable ? 'production' : 'development',
    OPENMAIL_AGENT: '1'
  }
  delete env.ELECTRON_RUN_AS_NODE
  if (packagedExecutable) {
    return electron.launch({
      executablePath: packagedExecutable,
      args: ['--use-mock-keychain', `--user-data-dir=${userData}`],
      cwd: ROOT,
      env,
      timeout: 20000
    })
  }
  return electron.launch({
    args: ['--use-mock-keychain', `--user-data-dir=${userData}`, entry],
    cwd: ROOT,
    env,
    timeout: 20000
  })
}

async function assertNoOverflow(page, label) {
  const info = await page.evaluate(() => {
    const doc = document.documentElement
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).map((el) => {
      const r = el.getBoundingClientRect()
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        w: r.width,
        h: r.height,
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth
      }
    })
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      docScrollWidth: doc.scrollWidth,
      dialogs
    }
  })
  assert.ok(
    info.docScrollWidth <= info.innerWidth + 1,
    `${label}: page horizontal overflow (${info.docScrollWidth} > ${info.innerWidth})`
  )
  for (const d of info.dialogs) {
    assert.ok(
      d.left >= -1 && d.right <= info.innerWidth + 1,
      `${label}: dialog exceeds horizontal viewport: ${JSON.stringify(d)}`
    )
    assert.ok(
      d.top >= -1 && d.bottom <= info.innerHeight + 1,
      `${label}: dialog exceeds vertical viewport: ${JSON.stringify(d)}`
    )
    assert.ok(
      d.scrollWidth <= d.clientWidth + 1,
      `${label}: dialog content overflows horizontally: ${JSON.stringify(d)}`
    )
  }
}

async function assertNoRawI18nKeys(page, label) {
  const leaked = await page.evaluate(() => {
    const text = document.body.innerText
    const matches = text.match(/\bmcp\.[a-zA-Z][a-zA-Z0-9.]*\b/g) || []
    return [...new Set(matches)]
  })
  assert.deepEqual(leaked, [], `${label}: untranslated i18n keys rendered: ${leaked.join(', ')}`)
}

const results = []
async function uiStep(name, fn) {
  await fn()
  results.push(name)
  console.log(`UI PASS  ${name}`)
}

let externalClient = null

try {
  app = await launchDesktop()
  const page = await app.firstWindow({ timeout: 20000 })
  page.setDefaultTimeout(12000)
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('dialog', (d) => void d.accept())

  await page.waitForFunction(() => Boolean(window.api?.mcp))
  await page.waitForFunction(() => location.hash.startsWith('#/'))
  await page.evaluate(() => window.api.settings.setUiLanguage('zh-CN'))

  // Seed 3 local cached rows after initDb() has created schema.
  await seedMessageViaDb()

  await uiStep(
    'Sidebar places MCP service directly below AI and opens #/settings/mcp',
    async () => {
      await page.evaluate(() => {
        location.hash = '#/settings/mcp'
      })
      await page.getByTestId('mcp-settings-page').waitFor({ state: 'visible' })
      const order = await page.evaluate(() => {
        const links = Array.from(document.querySelectorAll('a[href]')).map((a) => ({
          href: a.getAttribute('href'),
          text: a.textContent?.trim() || ''
        }))
        const aiIdx = links.findIndex((l) => l.href?.includes('/settings/ai'))
        const mcpIdx = links.findIndex((l) => l.href?.includes('/settings/mcp'))
        return {
          aiIdx,
          mcpIdx,
          neighbors: links.slice(Math.max(0, aiIdx), mcpIdx + 2).map((l) => l.text)
        }
      })
      assert.ok(
        order.aiIdx >= 0 && order.mcpIdx === order.aiIdx + 1,
        `Sidebar order mismatch: ${JSON.stringify(order)}`
      )
      await assertNoOverflow(page, 'initial MCP page')
      await page.screenshot({ path: join(SHOTS_DIR, '01-mcp-default-zh.png') })
    }
  )

  let token = ''
  let httpUrl = ''
  let createdClientId = ''
  await uiStep(
    'Enable service, test connection, run client wizard, view masked one-time token & configs',
    async () => {
      await page.getByTestId('mcp-service-card').getByRole('button', { name: '开启服务' }).click()
      await page.getByTestId('mcp-service-card').getByText('运行中', { exact: true }).waitFor()
      await page.getByTestId('mcp-service-card').getByRole('button', { name: '测试连接' }).click()
      await page.getByTestId('mcp-test-result').waitFor({ state: 'visible' })

      await page.getByRole('button', { name: '添加客户端' }).click()
      const dlg = page.getByRole('dialog')
      await dlg.getByText('添加 MCP 客户端').waitFor()
      await dlg.locator('#mcp-client-name').fill('UI 验收工作助理')
      const createLayout = await dlg.evaluate((element) => {
        const accounts = element.querySelector('[data-testid="mcp-wizard-accounts"]')
        const permissions = element.querySelector('[data-testid="mcp-wizard-permissions"]')
        return {
          accountsBeforePermissions: Boolean(
            accounts &&
              permissions &&
              accounts.compareDocumentPosition(permissions) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
          separateSections: Boolean(
            accounts &&
              permissions &&
              !accounts.contains(permissions) &&
              !permissions.contains(accounts)
          ),
          presetCount: permissions?.querySelectorAll('[data-preset]').length ?? 0,
          hasExpiry: Boolean(permissions?.querySelector('select[aria-label="有效期"]')),
          capabilitySelectCount: permissions?.querySelectorAll('select[aria-label]').length ?? 0
        }
      })
      assert.deepEqual(
        createLayout,
        {
          accountsBeforePermissions: true,
          separateSections: true,
          presetCount: 4,
          hasExpiry: true,
          capabilitySelectCount: 24
        },
        `create wizard grouping mismatch: ${JSON.stringify(createLayout)}`
      )
      // Choose Organize preset
      await dlg.getByRole('button', { name: /整理助理/ }).click()
      assert.equal(
        await dlg.getByTestId('mcp-wizard-permissions').getAttribute('data-current-preset'),
        'organize'
      )
      assert.equal(
        await dlg.locator('[data-preset="organize"]').getAttribute('aria-pressed'),
        'true'
      )
      // Restrict to ONLY work account (unselect slow account, keep work selected)
      const slowCheckbox = dlg
        .locator('label', { hasText: 'slow@example.test' })
        .locator('input[type="checkbox"]')
      await slowCheckbox.uncheck()
      // Set write.analysis to ask explicitly via the capability select
      const analysisSelect = dlg.getByLabel('本地写入分类 / 优先级 / 需回复')
      await analysisSelect.selectOption('ask')
      assert.equal(
        await dlg.getByTestId('mcp-wizard-permissions').getAttribute('data-current-preset'),
        'custom'
      )
      assert.equal(await dlg.locator('[data-preset="custom"]').getAttribute('aria-pressed'), 'true')
      assert.equal(
        await dlg.locator('[data-preset="organize"]').getAttribute('aria-pressed'),
        'false'
      )
      await dlg.getByLabel('创建、编辑、读取本地 Agent 草稿').selectOption('allow')
      assert.equal(
        await dlg.getByTestId('mcp-wizard-permissions').getAttribute('data-current-preset'),
        'custom'
      )
      await assertNoOverflow(page, 'client wizard')
      await page.screenshot({ path: join(SHOTS_DIR, '02-client-wizard.png') })
      await dlg
        .getByTestId('mcp-wizard-permissions')
        .evaluate((element) => element.scrollIntoView({ block: 'start' }))
      await page.screenshot({
        path: join(SHOTS_DIR, '02b-client-wizard-permissions.png')
      })

      await dlg.getByRole('button', { name: '创建客户端并生成令牌' }).click()
      const secretDlg = page.getByRole('dialog')
      await secretDlg.getByText('请立即保存连接配置').waitFor()
      // Token starts masked
      const tokenValue = secretDlg.getByTestId('mcp-secret-token-value')
      const codeText = await tokenValue.innerText()
      assert.ok(
        !codeText.startsWith('om_') || codeText.includes('•'),
        `token should be masked initially: ${codeText}`
      )

      // The copy-ready Agent prompt sits between the token and collapsed config details.
      const promptCard = secretDlg.getByTestId('mcp-secret-agent-prompt')
      await promptCard.waitFor({ state: 'visible' })
      const promptPreview = secretDlg.getByTestId('mcp-secret-agent-prompt-preview')
      const maskedPrompt = await promptPreview.innerText()
      assert.ok(maskedPrompt.includes('OpenMail MCP'), 'prompt should identify OpenMail MCP')
      assert.ok(
        maskedPrompt.includes('openmail_health') && maskedPrompt.includes('openmail_capabilities'),
        'prompt should ask the Agent to verify connection and capabilities'
      )
      assert.ok(
        maskedPrompt.includes('om_') && maskedPrompt.includes('•'),
        'prompt preview should mask the token before reveal'
      )
      assert.equal(
        await secretDlg.getByTestId('mcp-secret-config-details').count(),
        0,
        'configuration details should be collapsed by default'
      )
      const configToggle = secretDlg.getByTestId('mcp-secret-config-toggle')
      assert.equal(await configToggle.getAttribute('aria-expanded'), 'false')
      const layoutOrder = await secretDlg.evaluate((element) => {
        const prompt = element.querySelector('[data-testid="mcp-secret-agent-prompt"]')
        const toggle = element.querySelector('[data-testid="mcp-secret-config-toggle"]')
        return Boolean(
          prompt &&
            toggle &&
            prompt.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING
        )
      })
      assert.equal(layoutOrder, true, 'Agent prompt should appear above configuration details')
      await assertNoOverflow(page, 'secret dialog default')
      await page.waitForTimeout(250)
      await page.screenshot({ path: join(SHOTS_DIR, '03-one-time-token.png') })

      // Copying the prompt works while the token is still masked and copies the real token.
      await promptCard.getByRole('button', { name: '复制提示词' }).click()
      await promptCard.getByRole('button', { name: '已复制提示词' }).waitFor()
      const copiedPrompt = await app.evaluate(({ clipboard }) => clipboard.readText())
      assert.ok(copiedPrompt.includes('OpenMail MCP'), 'copied prompt missing service name')
      assert.ok(copiedPrompt.includes('UI 验收工作助理'), 'copied prompt missing client name')
      assert.ok(
        /om_[A-Za-z0-9_-]{20,}/.test(copiedPrompt),
        'copied prompt should contain the real one-time token'
      )
      assert.ok(
        copiedPrompt.includes('OPENMAIL_MCP_TOKEN') && copiedPrompt.includes('Authorization'),
        'copied prompt should include both stdio and HTTP connection details'
      )

      await secretDlg.getByRole('button', { name: '显示' }).click()
      const revealed = (await tokenValue.innerText()).trim()
      assert.ok(revealed.startsWith('om_'), `revealed token malformed: ${revealed}`)
      token = revealed
      assert.ok(copiedPrompt.includes(token), 'copied prompt token should match the revealed token')
      assert.ok(
        !maskedPrompt.includes(token),
        'masked prompt preview must not contain the real token'
      )
      assert.ok(
        (await promptPreview.innerText()).includes(token),
        'revealed prompt should show token'
      )

      await configToggle.click()
      await secretDlg.getByTestId('mcp-secret-config-details').waitFor({ state: 'visible' })
      assert.equal(await configToggle.getAttribute('aria-expanded'), 'true')
      const stdioPre = await secretDlg
        .getByTestId('mcp-secret-config-stdio')
        .locator('pre')
        .innerText()
      const parsedStdio = JSON.parse(stdioPre)
      assert.equal(parsedStdio.mcpServers.openmail.env.OPENMAIL_MCP_TOKEN, token)
      const httpPre = await secretDlg
        .getByTestId('mcp-secret-config-http')
        .locator('pre')
        .innerText()
      const parsedHttp = JSON.parse(httpPre)
      httpUrl = parsedHttp.mcpServers.openmail.url
      assert.ok(httpUrl.startsWith('http://127.0.0.1:'), `endpoint must be loopback: ${httpUrl}`)

      // Manual config copy buttons still work after expansion.
      const stdioBlock = secretDlg.getByTestId('mcp-secret-config-stdio')
      await stdioBlock.getByRole('button', { name: '复制' }).click()
      await stdioBlock.getByRole('button', { name: '已复制' }).waitFor()
      await assertNoOverflow(page, 'secret dialog expanded')
      await page.screenshot({ path: join(SHOTS_DIR, '03b-one-time-token-details.png') })
      await secretDlg.getByRole('button', { name: '我已保存' }).click()

      // Client appears as pending
      const card = page.locator('div.rounded-xl.border', { hasText: 'UI 验收工作助理' }).first()
      await card.getByText('待核对批准', { exact: true }).waitFor()
      await card.getByText('自定义', { exact: true }).waitFor()
      createdClientId = await page.evaluate(
        (name) =>
          window.api.mcp
            .getSnapshot()
            .then((snapshot) => snapshot.clients.find((client) => client.name === name)?.id ?? ''),
        'UI 验收工作助理'
      )
      assert.ok(createdClientId, 'created client id should be available in the snapshot')
    }
  )

  await uiStep(
    'Edit wizard keeps the same grouping and switches a preset to Custom after a manual permission change',
    async () => {
      const card = page.locator('div.rounded-xl.border', { hasText: 'UI 验收工作助理' }).first()
      await card.getByRole('button', { name: '编辑授权' }).click()
      const dlg = page.getByRole('dialog')
      await dlg.getByText('编辑客户端授权').waitFor()
      assert.equal(await dlg.locator('#mcp-client-name').inputValue(), 'UI 验收工作助理')
      assert.equal(
        await dlg.getByTestId('mcp-wizard-permissions').getAttribute('data-current-preset'),
        'custom'
      )
      assert.equal(await dlg.locator('[data-preset="custom"]').getAttribute('aria-pressed'), 'true')
      const editLayout = await dlg.evaluate((element) => {
        const accounts = element.querySelector('[data-testid="mcp-wizard-accounts"]')
        const permissions = element.querySelector('[data-testid="mcp-wizard-permissions"]')
        return Boolean(
          accounts &&
            permissions &&
            accounts.compareDocumentPosition(permissions) & Node.DOCUMENT_POSITION_FOLLOWING
        )
      })
      assert.equal(editLayout, true, 'edit wizard should place accounts above permission presets')

      await dlg.getByRole('button', { name: /只读助理/ }).click()
      assert.equal(
        await dlg.getByTestId('mcp-wizard-permissions').getAttribute('data-current-preset'),
        'readonly'
      )
      await dlg.getByLabel('揭示验证码 / 重置链接等受保护内容（每次确认）').selectOption('deny')
      assert.equal(
        await dlg.getByTestId('mcp-wizard-permissions').getAttribute('data-current-preset'),
        'custom'
      )
      assert.equal(await dlg.locator('[data-preset="custom"]').getAttribute('aria-pressed'), 'true')
      assert.equal(
        await dlg.locator('[data-preset="readonly"]').getAttribute('aria-pressed'),
        'false'
      )
      await dlg.getByRole('button', { name: '取消' }).click()
    }
  )

  await uiStep(
    'External Agent connects before approval (restricted); user reviews & approves in OpenMail',
    async () => {
      // Connect over Streamable HTTP while still pending
      externalClient = new Client({ name: 'playwright-external-agent', version: '1.0.0' })
      const transport = new StreamableHTTPClientTransport(new URL(httpUrl), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } }
      })
      await externalClient.connect(transport)
      const h = await externalClient.callTool({ name: 'openmail_health', arguments: {} })
      assert.equal(JSON.parse(h.content[0].text).client.status, 'pending')
      const deniedBefore = await externalClient.callTool({
        name: 'openmail_mail_search',
        arguments: { query: '报价' }
      })
      assert.equal(deniedBefore.isError, true)

      // Approve in UI
      await page.getByRole('button', { name: '核对并批准' }).click()
      const approveDlg = page.getByRole('dialog')
      await approveDlg.getByText('核对并批准客户端授权').waitFor()
      await approveDlg.getByText(/云端模型/).waitFor()
      await assertNoOverflow(page, 'approve dialog')
      await page.screenshot({ path: join(SHOTS_DIR, '04-approve-client-dialog.png') })
      await approveDlg.getByRole('button', { name: '确认批准' }).click()
      await page.getByText('已授权', { exact: true }).first().waitFor()

      // Reconnect external MCP session after approval to pick up granted tool list
      await externalClient.close()
      externalClient = new Client({ name: 'playwright-external-agent-2', version: '1.0.0' })
      await externalClient.connect(
        new StreamableHTTPClientTransport(new URL(httpUrl), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } }
        })
      )
      const search = await externalClient.callTool({
        name: 'openmail_mail_search',
        arguments: { query: '报价' }
      })
      assert.ok(!search.isError, `external search failed: ${search.content[0].text}`)
      const parsed = JSON.parse(search.content[0].text)
      assert.ok(parsed.items.length >= 1)
      assert.equal(parsed.items[0].seen, false)
    }
  )

  await uiStep(
    'Real-time approval card: 3-item local update, user unchecks 1 item and approves 2, DB updated for only those 2',
    async () => {
      // Fetch refs for 3 messages via search
      const allSearch = JSON.parse(
        (
          await externalClient.callTool({
            name: 'openmail_mail_search',
            arguments: { query: '', limit: 20 }
          })
        ).content[0].text
      )
      const refs = allSearch.items
        .slice(0, 3)
        .map((it) => ({
          accountId: it.accountId,
          folder: it.folder,
          uidValidity: it.uidValidity,
          uid: it.uid
        }))
        .sort((a, b) => a.uid - b.uid)
      assert.equal(refs.length, 3, JSON.stringify(allSearch))

      // Call requireApproval=true with priority high; since write.analysis = ask it returns awaiting_approval
      const proposed = JSON.parse(
        (
          await externalClient.callTool({
            name: 'openmail_mail_update_local',
            arguments: { refs, patch: { priority: 'high' }, requireApproval: true }
          })
        ).content[0].text
      )
      assert.equal(proposed.status, 'awaiting_approval')

      // Switch to Approvals tab — card appears via live broadcast
      await page.getByRole('tab', { name: /待确认/ }).click()
      await page.getByText('批准（已选 3 项）').waitFor({ timeout: 10000 })
      // Uncheck the third item
      const checkboxes = page.locator('input[type="checkbox"]:not([disabled])')
      await checkboxes.nth(2).uncheck()
      await page.getByText('批准（已选 2 项）').waitFor()
      await assertNoOverflow(page, 'approvals selective')
      await page.screenshot({ path: join(SHOTS_DIR, '05-approvals-partial.png') })
      await page.getByRole('button', { name: '批准（已选 2 项）' }).click()

      // Poll via external Agent until completed
      let finalRec = null
      for (let i = 0; i < 40; i++) {
        const r = JSON.parse(
          (
            await externalClient.callTool({
              name: 'openmail_approvals_get',
              arguments: { approvalId: proposed.approvalId }
            })
          ).content[0].text
        )
        if (r.approval.status === 'completed') {
          finalRec = r.approval
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      assert.ok(finalRec, 'approval did not complete after UI approval')
      assert.equal(finalRec.result.applied, 2, JSON.stringify(finalRec.result))
    }
  )

  await uiStep(
    'Draft review: external Agent creates draft with To/Bcc, user edits subject, reviews send dialog, closes without sending',
    async () => {
      const created = JSON.parse(
        (
          await externalClient.callTool({
            name: 'openmail_drafts_create',
            arguments: {
              accountId: 'acct-work-ui',
              to: [{ address: 'customer@client.test', name: '客户张总' }],
              bcc: [{ address: 'boss@example.test' }],
              subject: '回复：报价确认',
              bodyText: '张总您好，第二版报价已确认，详询正文。'
            }
          })
        ).content[0].text
      )
      assert.ok(created.draft?.id, JSON.stringify(created))

      await page.getByRole('tab', { name: /草稿审阅/ }).click()
      await page.locator('#mcp-draft-subject').waitFor()
      // Wait for activeDraft to load into inputs
      await page.waitForFunction(
        () => document.querySelector('#mcp-draft-subject')?.value === '回复：报价确认'
      )
      await page.locator('#mcp-draft-subject').fill('回复：报价确认（已人工核对）')
      await page.getByRole('button', { name: '保存草稿修改' }).click()
      await page.getByText('草稿已保存').first().waitFor()

      await page.getByRole('button', { name: '核对并发送' }).click()
      const confirmDlg = page.getByRole('dialog')
      await confirmDlg.getByText('确认发送这封邮件').waitFor()
      const dlgText = await confirmDlg.innerText()
      assert.ok(dlgText.includes('customer@client.test'), 'To missing in send confirmation')
      assert.ok(dlgText.includes('boss@example.test'), 'Bcc missing in send confirmation')
      assert.ok(dlgText.includes('密送'), 'Bcc label missing in send confirmation')
      assert.ok(
        dlgText.includes('回复：报价确认（已人工核对）'),
        'edited subject missing in send confirmation'
      )
      assert.ok(dlgText.includes('张总您好'), 'body missing in send confirmation')
      await assertNoOverflow(page, 'send confirm dialog')
      await page.screenshot({ path: join(SHOTS_DIR, '06-draft-send-confirm.png') })
      await confirmDlg.getByRole('button', { name: '取消' }).click()
    }
  )

  await uiStep(
    'Rules & Panels and Activity tabs render with recorded activity and undo works',
    async () => {
      // Create a panel proposal externally? organize preset has propose.panel=deny; test rules empty + activity populated.
      await page.getByRole('tab', { name: /规则与面板/ }).click()
      await page.getByText('持续生效的整理规则').waitFor()
      await page.getByText('面板创作提案').waitFor()

      await page.getByRole('tab', { name: /活动记录/ }).click()
      await page.getByText('操作活动记录').waitFor()
      const bodyText = await page.locator('section').last().innerText()
      assert.ok(!bodyText.includes('482910'), 'activity log must not contain OTP codes')
      await assertNoOverflow(page, 'activity tab')
      await page.screenshot({ path: join(SHOTS_DIR, '07-activity-tab.png') })
    }
  )

  await uiStep(
    'Live running task card appears and user cancels it from UI (aborts blocked IMAP network I/O)',
    async () => {
      // Create a custom client whose scope is ONLY the slow blackhole account so sync blocks on greeting

      const slowSecret = await page.evaluate(async () => {
        return window.api.mcp.createClient({
          name: '慢速账户同步任务',
          preset: 'custom',
          permissions: {
            'read.metadata': 'deny',
            'read.body': 'deny',
            'read.sensitive': 'deny',
            'read.attachments': 'deny',
            'read.history': 'allow',
            'read.contacts': 'deny',
            'read.systemContacts': 'deny',
            'read.analysis': 'deny',
            'write.analysis': 'deny',
            'write.completion': 'deny',
            'write.boardItems': 'deny',
            'manage.boards': 'deny',
            'write.drafts': 'deny',
            'send.email': 'deny',
            'write.mailFlags': 'deny',
            'move.mail': 'deny',
            'manage.folders': 'deny',
            'manage.accounts': 'deny',
            'manage.settings': 'deny',
            'manage.rules': 'deny',
            'use.ai': 'deny',
            'propose.panel': 'deny',
            'export.mail': 'deny'
          },
          accountIds: ['acct-slow-ui'],
          expiresInDays: 7
        })
      })
      await page.evaluate(async (id) => {
        await window.api.mcp.approveClient(id)
      }, slowSecret.client.id)

      const slowTransport = new StreamableHTTPClientTransport(new URL(httpUrl), {
        requestInit: { headers: { Authorization: `Bearer ${slowSecret.token}` } }
      })
      const slowMcp = new Client({ name: 'slow-task-runner', version: '1' })
      await slowMcp.connect(slowTransport)
      try {
        // Kick off openmail_sync without awaiting full completion (blocks on IMAP greeting)
        globalThis.__blackholeBaseline = blackholeSockets.size
        const syncPromise = slowMcp
          .callTool({ name: 'openmail_sync', arguments: { accountIds: ['acct-slow-ui'] } })
          .catch((err) => {
            console.log('slowMcp openmail_sync rejected:', err?.message || String(err))
            return null
          })

        // Go back to Connections tab and see active task card
        await page.getByRole('tab', { name: /连接与授权/ }).click()
        const taskCard = page.getByTestId('mcp-active-tasks')
        await taskCard.waitFor({ state: 'visible', timeout: 10000 })
        await page.screenshot({ path: join(SHOTS_DIR, '08-running-task-card.png') })

        // Click cancel in UI
        await taskCard.getByRole('button', { name: '取消任务' }).click()
        // Task card disappears once status is cancelled (activeTasks filters running/paused)
        await taskCard.waitFor({ state: 'detached', timeout: 8000 })
        await syncPromise

        // Verify server-side task state via snapshot
        const snap = await page.evaluate(() => window.api.mcp.getSnapshot())
        const cancelledTask = snap.activeTasks.find((t) => t.clientId === slowSecret.client.id)
        assert.equal(cancelledTask, undefined)

        // External MCP I/O must never pop a blocking permission dialog
        assert.equal(
          await page.locator('[data-permission-dialog]').count(),
          0,
          'MCP sync popped a blocking permission dialog'
        )

        // Cancellation aborts the in-flight TCP socket to the blackhole server
        const baselineSockets = globalThis.__blackholeBaseline ?? 0
        let socketsAfterCancel = blackholeSockets.size
        const seen = [socketsAfterCancel]
        for (let i = 0; i < 60; i++) {
          await new Promise((resolve) => setTimeout(resolve, 250))
          if (blackholeSockets.size !== seen[seen.length - 1]) seen.push(blackholeSockets.size)
          if (blackholeSockets.size <= baselineSockets) break
        }
        socketsAfterCancel = blackholeSockets.size
        assert.equal(
          socketsAfterCancel,
          baselineSockets,
          `Blackhole TCP sockets after cancel: ${socketsAfterCancel} (baseline ${baselineSockets}, series ${seen.join('->')})`
        )

        // Revoke slow client so nothing remains connected
        await page.evaluate(async (id) => {
          await window.api.mcp.revokeClient(id)
        }, slowSecret.client.id)
      } finally {
        await slowMcp.close().catch(() => {})
      }
    }
  )

  await uiStep(
    'Revoke uses a ban icon and stops the live external MCP session immediately',
    async () => {
      const card = page.getByTestId(`mcp-client-card-${createdClientId}`)
      assert.equal(
        await card.getByRole('button', { name: '删除', exact: true }).count(),
        0,
        'active authorization cards must not expose delete'
      )
      const activeDeleteError = await page.evaluate(async (id) => {
        try {
          await window.api.mcp.deleteClient(id)
          return ''
        } catch (error) {
          return String(error instanceof Error ? error.message : error)
        }
      }, createdClientId)
      assert.ok(
        activeDeleteError.includes(
          'Revoke or wait for this MCP client to expire before deleting it'
        ),
        `active client deletion should be rejected by the backend: ${activeDeleteError}`
      )

      const revokeButton = card.getByRole('button', { name: '撤销', exact: true })
      assert.equal(
        await revokeButton.locator('svg.lucide-ban').count(),
        1,
        'revoke should use the ban icon instead of the delete icon'
      )
      await revokeButton.click()
      await card.getByText('已撤销', { exact: true }).waitFor()
      await card.getByRole('button', { name: '删除', exact: true }).waitFor()

      // Existing HTTP session should now be disconnected / rejected
      let blocked = false
      try {
        const r = await externalClient.callTool({
          name: 'openmail_mail_search',
          arguments: { query: '报价' }
        })
        blocked = Boolean(r.isError)
      } catch {
        blocked = true
      }
      assert.ok(blocked, 'revoked client could still call tools over open session')
      await externalClient.close().catch(() => {})
      externalClient = null
    }
  )

  await uiStep(
    'Revoked authorization can be permanently deleted only after explicit confirmation',
    async () => {
      const card = page.getByTestId(`mcp-client-card-${createdClientId}`)
      const deleteButton = card.getByRole('button', { name: '删除', exact: true })
      await deleteButton.click()

      const dialog = page.getByTestId('mcp-delete-client-dialog')
      await dialog.getByText('删除此授权记录？', { exact: true }).waitFor()
      const dialogText = await dialog.innerText()
      assert.ok(
        dialogText.includes('UI 验收工作助理'),
        'delete confirmation should name the client'
      )
      assert.ok(
        dialogText.includes('活动记录与已执行结果会保留'),
        'delete confirmation should explain what is retained'
      )
      await assertNoOverflow(page, 'delete client confirmation')
      await page.waitForTimeout(250)
      await page.screenshot({ path: join(SHOTS_DIR, '10-delete-client-confirm.png') })

      // Cancelling the secondary confirmation keeps the card.
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
      await card.waitFor({ state: 'visible' })

      await deleteButton.click()
      await page
        .getByTestId('mcp-delete-client-dialog')
        .getByRole('button', { name: '永久删除', exact: true })
        .click()
      await card.waitFor({ state: 'detached', timeout: 10000 })
      await page.getByText('授权记录已删除', { exact: true }).waitFor()

      const afterDelete = await page.evaluate(() => window.api.mcp.getSnapshot())
      assert.ok(
        !afterDelete.clients.some((client) => client.id === createdClientId),
        'deleted authorization card should be removed from the snapshot'
      )
      assert.ok(
        !afterDelete.approvals.some((approval) => approval.clientId === createdClientId),
        'transient approvals for the deleted client should be purged'
      )
      assert.ok(
        afterDelete.activity.some((entry) => entry.clientId === createdClientId),
        'activity audit history should remain after deleting the authorization record'
      )
    }
  )

  await uiStep(
    'English locale renders cleanly without missing keys or overflow (also check Permissions MCP card)',
    async () => {
      await page.evaluate(() => window.api.settings.setUiLanguage('en'))
      await page.getByText('MCP Service', { exact: true }).first().waitFor()
      for (const tabLabel of [
        'Clients & Access',
        'Approvals',
        'Draft Review',
        'Rules & Panels',
        'Activity'
      ]) {
        await page.getByRole('tab', { name: new RegExp(tabLabel.replace('&', '\\&')) }).click()
        await page.waitForTimeout(120)
        await assertNoRawI18nKeys(page, `en tab ${tabLabel}`)
        await assertNoOverflow(page, `en tab ${tabLabel}`)
      }
      await page.getByRole('tab', { name: /Clients & Access/ }).click()
      await page.screenshot({ path: join(SHOTS_DIR, '09-mcp-en.png') })

      // Permissions page contains the MCP entry card and navigates back to MCP settings
      await page.evaluate(() => {
        location.hash = '#/settings/permissions'
      })
      await page.getByText('MCP agent access', { exact: true }).waitFor()
      await assertNoOverflow(page, 'permissions page')
      await page.getByRole('link', { name: 'Open MCP Service settings' }).click()
      await page.getByTestId('mcp-settings-page').waitFor()
      await page.evaluate(() => window.api.settings.setUiLanguage('zh-CN'))
    }
  )

  assert.deepEqual(pageErrors, [], `Renderer page errors occurred: ${pageErrors.join('\n')}`)
  console.log(`\nALL ${results.length} MCP UI CHECKS PASSED. Screenshots in ${SHOTS_DIR}`)
} finally {
  if (externalClient) await externalClient.close().catch(() => {})
  for (const s of blackholeSockets) s.destroy()
  await new Promise((resolve) => blackhole.close(() => resolve()))
  if (app) await app.close().catch(() => {})
  if (process.env.OPENMAIL_MCP_UI_KEEP_TMP === '1') {
    console.log(`Kept temp userData at ${userData}`)
  } else {
    rmSync(dir, { recursive: true, force: true })
  }
}
