#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'
import { build } from 'esbuild'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.env.OPENMAIL_SMART_BOARDS_ELECTRON_CHILD !== '1') {
  const executable =
    process.platform === 'darwin'
      ? join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
      : process.platform === 'win32'
        ? join(ROOT, 'node_modules/electron/dist/electron.exe')
        : join(ROOT, 'node_modules/electron/dist/electron')
  const result = spawnSync(executable, [fileURLToPath(import.meta.url)], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      OPENMAIL_SMART_BOARDS_ELECTRON_CHILD: '1'
    },
    stdio: 'inherit'
  })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}
const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const dir = mkdtempSync(join(tmpdir(), 'openmail-smart-boards-'))
const userData = join(dir, 'user-data')
const entry = join(dir, 'start.cjs')
const requests = []
let aiMode = 'ok'
mkdirSync(userData)
const shots = process.env.OPENMAIL_BOARD_SHOTS

async function checkRulePrimitives() {
  const result = await build({
    stdin: {
      contents: `
        export { actionDetails, pendingGroup, verificationDetails } from './src/main/smart-board-content.ts'
        export { acknowledgeBoardArrivals, isNewForBoard, noteBoardArrivals } from './src/main/smart-board-arrivals.ts'
      `,
      resolveDir: ROOT
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    logLevel: 'silent'
  })
  const rules = { exports: {} }
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(
    rules,
    rules.exports,
    () => {}
  )
  const {
    actionDetails,
    pendingGroup,
    verificationDetails,
    acknowledgeBoardArrivals,
    isNewForBoard,
    noteBoardArrivals
  } = rules.exports
  const received = new Date(2026, 11, 17, 9, 0)
  const message = {
    accountId: 'work',
    uid: 1,
    uidValidity: 1,
    date: received.getTime(),
    subject: '报价确认',
    from: { name: 'GitHub', address: 'noreply@github.test' },
    snippet: '工作项目报价',
    aiSummary: '请确认报价',
    categoryId: 'work'
  }
  const today = actionDetails(message, '请在今天下午5点前确认第二版报价。\n谢谢')
  assert.equal(new Date(today.deadline.at).getHours(), 17)
  assert.equal(today.deadline.dateOnly, false)
  assert.equal(today.evidence, '请在今天下午5点前确认第二版报价。')
  const friday = actionDetails(message, '请在周五前回复参加人数。')
  assert.equal(new Date(friday.deadline.at).getDay(), 5)
  assert.equal(friday.deadline.dateOnly, true)
  assert.equal(actionDetails(message, '请查看附件并告诉我是否需要调整交付范围。').deadline, null)
  assert.equal(
    verificationDetails(message, '登录验证码 382619，10 分钟内有效。').expiresAt,
    received.getTime() + 600000
  )
  assert.equal(verificationDetails(message, '请使用 382619 验证你的账号。').expiresAt, null)
  assert.equal(pendingGroup(message, '工作', '工作邮箱'), 'work')
  noteBoardArrivals('work', [{ uid: 1, uidValidity: 1 }])
  for (const board of ['important', 'pending', 'verification']) {
    assert.equal(isNewForBoard(board, { accountId: 'work', uid: 1, uidValidity: 1 }), true)
  }
  assert.equal(
    acknowledgeBoardArrivals('pending', [{ accountId: 'work', uid: 1, uidValidity: 1 }]),
    true
  )
  assert.equal(isNewForBoard('pending', { accountId: 'work', uid: 1, uidValidity: 1 }), false)
  assert.equal(isNewForBoard('important', { accountId: 'work', uid: 1, uidValidity: 1 }), true)
  await acknowledgeBoardArrivals('important', [{ accountId: 'work', uid: 1, uidValidity: 1 }])
  await acknowledgeBoardArrivals('verification', [{ accountId: 'work', uid: 1, uidValidity: 1 }])
  assert.equal(
    acknowledgeBoardArrivals('verification', [{ accountId: 'work', uid: 1, uidValidity: 1 }]),
    false
  )
  console.log('Deadline evidence, OTP expiry, category heuristics and per-board arrivals passed.')
}

writeFileSync(
  join(userData, 'accounts.json'),
  JSON.stringify({
    accounts: [
      ['work', '工作邮箱'],
      ['personal', '个人邮箱']
    ].map(([id, label]) => ({
      id,
      provider: 'custom',
      email: `${id}@example.test`,
      label,
      username: `${id}@example.test`,
      imap: { host: '127.0.0.1', port: 1, encryption: 'none' },
      smtp: { host: '127.0.0.1', port: 1, encryption: 'none' },
      fetchWindow: '7d',
      fetchHistoryFromMs: Date.now() - 7 * 86400000,
      encryptedPassword: 'eA==',
      createdAt: new Date().toISOString()
    }))
  })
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

const server = createServer(async (request, response) => {
  let raw = ''
  for await (const chunk of request) raw += chunk
  const body = JSON.parse(raw)
  requests.push(body)
  if (aiMode === 'slow') await new Promise((resolve) => setTimeout(resolve, 50))
  if (aiMode === 'bad') {
    response.writeHead(500, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'fixture failure' } }))
    return
  }
  const content =
    aiMode === 'category'
      ? JSON.stringify({
          scope: 'matching',
          include: [{ field: 'category', terms: ['工作'] }],
          exclude: [],
          groups: [],
          grouping: 'none',
          sort: 'newest'
        })
      : aiMode === 'stale'
        ? JSON.stringify({
            scope: 'matching',
            include: [{ field: 'subject', terms: ['不会存在的主题'] }],
            exclude: [],
            groups: [],
            grouping: 'built-in',
            sort: 'newest'
          })
        : JSON.stringify({
            scope: 'matching',
            include: [{ field: 'text', terms: ['报价', '交期'] }],
            exclude: [{ field: 'text', terms: ['订阅收据'] }],
            groups: [{ label: '客户确认', when: [{ field: 'text', terms: ['报价'] }] }],
            grouping: 'built-in',
            sort: 'deadline'
          })
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(
    JSON.stringify({
      id: 'boards-fixture',
      object: 'chat.completion',
      created: 1,
      model: 'fixture-model',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    })
  )
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
let app

function launchDesktop() {
  const environment = {
    ...process.env,
    NODE_ENV: 'development',
    OPENMAIL_AGENT: '1'
  }
  delete environment.ELECTRON_RUN_AS_NODE
  return electron.launch({
    args: [`--user-data-dir=${userData}`, entry],
    cwd: ROOT,
    env: environment,
    timeout: 15000
  })
}

try {
  await checkRulePrimitives()
  app = await launchDesktop()
  const page = await app.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(8000)
  await page.waitForFunction(() => Boolean(window.api?.smartBoards))
  await page.waitForFunction(() => location.hash === '#/mail/inbox')
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.evaluate(async (url) => {
    await window.api.settings.setUiLanguage('zh-CN')
    await window.api.settings.setCategories(
      [
        {
          id: 'work',
          name: '工作',
          instructions: '工作相关邮件',
          action: { kind: 'none' },
          icon: 'Briefcase',
          countMode: 'unread'
        }
      ],
      { kind: 'none' },
      true,
      'unread'
    )
    await window.api.settings.setAiEnabled(true)
    await window.api.settings.setAiApi({
      protocol: 'openai-compatible',
      baseUrl: url,
      model: 'fixture-model',
      authMode: 'none',
      extraHeaders: ''
    })
  }, `http://127.0.0.1:${port}/v1`)

  const db = new Database(join(userData, 'cache.sqlite'))
  const now = Date.now()
  try {
    db.exec('PRAGMA busy_timeout = 2000')
    const add = db.prepare(
      `INSERT INTO messages(account_id, uid_validity, uid, message_id, subject, from_name, from_address, date_ms, seen, body_text, fetched_at_ms, category_id, ai_summary, ai_priority, ai_needs_reply, categorized_at, thread_key, is_verification, verification_code)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const rows = [
      [
        'work',
        1,
        'quote@example.test',
        '第二版报价确认',
        '林小雨',
        'lin@example.test',
        now - 60000,
        0,
        '请在今天下午5点前确认第二版报价和交期。',
        'work',
        '请确认第二版报价。',
        'high',
        1,
        'thread-quote@example.test',
        0,
        null
      ],
      [
        'work',
        2,
        'quote-extra@example.test',
        '补充报价范围',
        '林小雨',
        'lin@example.test',
        now - 30000,
        0,
        '请补充确认报价范围。',
        'work',
        '补充确认报价范围。',
        'normal',
        1,
        'thread-quote@example.test',
        0,
        null
      ],
      [
        'work',
        3,
        'security@example.test',
        '账号安全提醒',
        '安全中心',
        'security@example.test',
        now - 20000,
        0,
        '请留意这个账号的新设备登录。',
        'work',
        '请留意新设备登录。',
        'high',
        0,
        'security@example.test',
        0,
        null
      ],
      [
        'personal',
        4,
        'school@example.test',
        '周末活动回执',
        '老师',
        'school@example.test',
        now - 10000,
        0,
        '请在周五前回复参加人数。',
        null,
        '请回复参加人数。',
        'normal',
        1,
        'school@example.test',
        0,
        null
      ],
      [
        'personal',
        5,
        'github@example.test',
        'GitHub 登录验证码',
        'GitHub',
        'github@example.test',
        now - 5000,
        0,
        '登录验证码 382619，10 分钟内有效。',
        null,
        null,
        null,
        0,
        'github@example.test',
        1,
        '382619'
      ],
      [
        'personal',
        6,
        'ticket@example.test',
        '动态验证码',
        '票务通',
        'ticket@example.test',
        now - 3600000,
        0,
        '验证码 195044，5 分钟内有效。',
        null,
        null,
        null,
        0,
        'ticket@example.test',
        1,
        '195044'
      ]
    ]
    for (const [
      account,
      uid,
      messageId,
      subject,
      name,
      address,
      date,
      seen,
      body,
      category,
      summary,
      priority,
      reply,
      thread,
      verification,
      code
    ] of rows) {
      add.run(
        account,
        uid,
        messageId,
        subject,
        name,
        address,
        date,
        seen,
        body,
        now,
        category,
        summary,
        priority,
        reply,
        now,
        thread,
        verification,
        code
      )
    }
  } finally {
    db.close()
  }

  const api = (fn, ...args) =>
    page.evaluate(([method, values]) => window.api.smartBoards[method](...values), [fn, args])
  const initial = await api('settings')
  assert.deepEqual(
    Object.values(initial).map((entry) => entry.enabled),
    [true, true, true]
  )
  assert.deepEqual(
    Object.values(initial).map((entry) => entry.description),
    [null, null, null]
  )
  const pending = await api('view', 'pending', false)
  assert.equal(pending.counts.total, 2)
  assert.ok(pending.groups.some((group) => group.labelKey === 'boards.work'))
  assert.ok(pending.groups.some((group) => group.labelKey === 'boards.personal'))
  const grouped = pending.groups
    .flatMap((group) => group.items)
    .find((item) => item.members.length === 2)
  assert.ok(grouped, 'same-account conversation collapses into one item')
  assert.equal(grouped.deadline.dateOnly, false)
  assert.equal(grouped.evidence, '请在今天下午5点前确认第二版报价和交期。')

  const important = await api('view', 'important', false)
  assert.equal(important.counts.total, 2)
  assert.equal(important.groups[0].labelKey, 'boards.priority')
  const verification = await api('view', 'verification', false)
  assert.equal(verification.counts.total, 2)
  assert.equal(verification.groups[0].items[0].verification.platform, 'GitHub')
  assert.equal(verification.groups[0].items[0].verification.expiresAt, now - 5000 + 600000)
  assert.equal(verification.groups[1].labelKey, 'boards.expired')

  await page.evaluate(() => window.api.messages.setCategory('work', 1, 'other'))
  const corrected = await page.evaluate(() => window.api.messages.get('work', 1, 'inbox'))
  assert.equal(corrected.categoryId, 'other')
  assert.equal(corrected.aiPriority, 'high')
  assert.equal(corrected.aiNeedsReply, true)
  console.log('Manual classification preserves importance, pending state and summary.')

  const token = await api('complete', 'important', [{ accountId: 'work', uid: 1, uidValidity: 1 }])
  assert.equal(typeof token, 'string')
  const afterComplete = await api('view', 'important', false)
  assert.equal(afterComplete.counts.total, 1)
  const pendingStill = await api('view', 'pending', false)
  assert.equal(pendingStill.counts.total, 2, 'completing one board leaves other boards intact')
  await api('undo', 'important', token)
  assert.equal((await api('view', 'important', false)).counts.total, 2)
  console.log('Independent completion and undo preserve the other board.')

  await api('setEnabled', 'important', false)
  const disabled = await api('overview')
  assert.equal(disabled.important.enabled, false)
  assert.equal(disabled.important.total, 0)
  assert.equal(disabled.pending.enabled, true)
  await api('setEnabled', 'important', true)
  assert.equal((await api('overview')).important.total, 2)
  console.log('Board switches persist and restore counts.')

  const description = '只看需要我确认报价或交期的邮件，归到「客户确认」，按截止时间排序。'
  const proposal = await api('generate', 'pending', description)
  assert.equal(proposal.view.counts.total, 1)
  assert.deepEqual(
    proposal.view.groups.map((group) => group.label),
    ['客户确认']
  )
  assert.equal(proposal.view.groups[0].items[0].members.length, 2)
  assert.equal(requests.length, 2, 'one probe, one rule generation')
  assert.match(JSON.stringify(requests[1]), /read-only filter/)
  assert.match(JSON.stringify(requests[1]), /工作邮箱/)
  assert.match(JSON.stringify(requests[1]), /工作/)
  const beforeApply = await api('settings')
  assert.equal(beforeApply.pending.description, null, 'generation does not commit the board')
  assert.equal((await api('view', 'pending', false)).counts.total, 2)
  await api('apply', 'pending', proposal.token)
  assert.equal((await api('settings')).pending.description, description)
  assert.equal((await api('view', 'pending', false)).counts.total, 1)
  await assert.rejects(
    () => api('apply', 'pending', proposal.token),
    /previewStale|preview has expired|预览已失效/i
  )

  aiMode = 'category'
  const categoryPreview = await api('generate', 'important', '只看工作分类中的来信')
  assert.equal(
    categoryPreview.view.counts.total,
    2,
    'category clauses match stored classifications'
  )
  aiMode = 'ok'
  aiMode = 'stale'
  const second = await api('generate', 'pending', '只看另一个范围')
  aiMode = 'ok'
  const third = await api('generate', 'pending', description)
  await assert.rejects(
    () => api('apply', 'pending', second.token),
    /previewStale|preview has expired|预览已失效/i
  )
  await api('setEnabled', 'pending', false)
  await api('apply', 'pending', third.token)
  assert.equal((await api('settings')).pending.enabled, false)
  await api('setEnabled', 'pending', true)
  assert.equal((await api('view', 'pending', false)).counts.total, 1)
  aiMode = 'bad'
  await assert.rejects(
    () => api('generate', 'pending', '无法生成'),
    /generateFailed|model could not generate|模型未能生成/
  )
  aiMode = 'ok'
  console.log(
    'AI preview is separate from applied configuration; stale and failed previews cannot apply.'
  )

  await page.evaluate(() => {
    location.hash = '#/settings/smart-boards'
  })
  await page.getByRole('heading', { name: '智能板块', exact: true }).waitFor()
  assert.equal(await page.getByRole('switch').count(), 3)
  if (shots) {
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(shots, 'settings.png') })
  }
  const verificationSwitch = page.getByRole('switch', { name: '启用验证码板块' })
  await verificationSwitch.click()
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="启用验证码板块"]')?.getAttribute('aria-checked') ===
      'false'
  )
  await page.evaluate(() => {
    location.hash = '#/mail/inbox'
  })
  await page.locator('a[href="#/mail/inbox"]').waitFor()
  assert.equal(await page.locator('a[href="#/verification"]').count(), 0)
  assert.equal(await page.locator('a[href="#/pending"]').count(), 1)
  await page.evaluate(() => {
    location.hash = '#/settings/smart-boards'
  })
  await page.getByRole('switch', { name: '启用验证码板块' }).click()
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="启用验证码板块"]')?.getAttribute('aria-checked') ===
      'true'
  )
  console.log('Settings exposes three independent switches and updates mailbox navigation.')

  await page.getByRole('textbox', { name: '板块描述', exact: true }).fill(description)
  await page.getByRole('button', { name: '生成并预览', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('预览 · 待处理', { exact: true }).waitFor()
  await dialog.getByText(/覆盖 6 封收件 · 1 项符合 · 1 个分组/).waitFor()
  if (shots) {
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(shots, 'preview.png') })
  }
  assert.equal(await dialog.getByRole('button', { name: '完成', exact: true }).count(), 0)
  assert.equal(await dialog.getByTitle('在此板块完成').isDisabled(), true)
  assert.equal(
    await page.evaluate(() => window.api.smartBoards.settings().then((s) => s.pending.description)),
    description
  )
  await dialog.getByRole('button', { name: '返回编辑', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '生成并预览', exact: true }).click()
  await dialog.getByText('预览 · 待处理', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '应用板块', exact: true }).click()
  await page.waitForFunction(() => location.hash === '#/pending')
  await page.getByRole('heading', { name: '客户确认', exact: true }).waitFor()
  await page
    .getByText(/会话中 2 封邮件/)
    .first()
    .waitFor()
  if (shots) {
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(shots, 'board.png') })
  }
  assert.equal(await page.locator('a[href="#/pending"]').getAttribute('data-active'), 'true')
  await page.getByTitle('在此板块完成').click()
  await page.getByText(/这个板块暂无待处理邮件|当前描述在本机收件箱中没有匹配邮件/).waitFor()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await page
    .getByText(/会话中 2 封邮件/)
    .first()
    .waitFor()
  console.log(
    'Full-board preview is read-only; apply opens the saved board; completion can be undone.'
  )

  await app.close()
  app = await launchDesktop()
  const reopened = await app.firstWindow({ timeout: 15000 })
  reopened.setDefaultTimeout(8000)
  await reopened.waitForFunction(() => Boolean(window.api?.smartBoards))
  const persisted = await reopened.evaluate(async () => ({
    settings: await window.api.smartBoards.settings(),
    pending: await window.api.smartBoards.view('pending', false),
    overview: await window.api.smartBoards.overview()
  }))
  assert.equal(persisted.settings.pending.description, description)
  assert.equal(persisted.pending.counts.total, 1)
  assert.equal(persisted.overview.important.total, 2)
  assert.equal(persisted.overview.verification.total, 2)
  console.log('Applied rules, switches and board state survive an application restart.')

  assert.deepEqual(errors, [])
  console.log(
    'smart boards: independent switches, preview/apply, grouping, correction and completion checks passed'
  )
} finally {
  if (app) await app.close()
  await new Promise((resolve) => server.close(resolve))
  rmSync(dir, { recursive: true, force: true })
}
