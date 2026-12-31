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
  for (const board of ['important', 'pending', 'verification', 'custom-board']) {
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
          title: '工作来信',
          icon: 'Briefcase',
          rule: {
            scope: 'matching',
            include: [{ field: 'category', terms: ['工作'] }],
            exclude: [],
            groups: [],
            grouping: 'none',
            sort: 'newest'
          }
        })
      : aiMode === 'stale'
        ? JSON.stringify({
            title: '不会存在',
            icon: 'Tag',
            rule: {
              scope: 'matching',
              include: [{ field: 'subject', terms: ['不会存在的主题'] }],
              exclude: [],
              groups: [],
              grouping: 'none',
              sort: 'newest'
            }
          })
        : JSON.stringify({
            title: '客户确认',
            icon: 'ReceiptText',
            rule: {
              scope: 'matching',
              include: [{ field: 'text', terms: ['报价', '交期'] }],
              exclude: [{ field: 'text', terms: ['订阅收据'] }],
              groups: [{ label: '客户确认', when: [{ field: 'text', terms: ['报价'] }] }],
              grouping: 'built-in',
              sort: 'deadline'
            }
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
        'high',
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
      ],
      [
        'work',
        7,
        'contract@example.test',
        '合同今天确认',
        '客户',
        'contract@example.test',
        now - 4000,
        0,
        '合同内容已确认，请在今天下班前回传盖章版本。',
        'work',
        '合同今天确认',
        'high',
        0,
        'contract@example.test',
        0,
        null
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
    initial.slice(0, 3).map((entry) => entry.id),
    ['important', 'pending', 'verification']
  )
  assert.deepEqual(
    initial.slice(0, 3).map((entry) => entry.enabled),
    [true, true, true]
  )
  assert.deepEqual(
    initial.slice(0, 3).map((entry) => entry.description),
    ['', '', '']
  )
  const migratedWork = initial.find((entry) => entry.id === 'category-work')
  assert.ok(migratedWork, 'legacy categories are migrated into custom boards')
  assert.equal(migratedWork.title, '工作')
  assert.equal((await api('view', migratedWork.id, false)).counts.total, 4)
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
  assert.equal(important.counts.total, 3)
  assert.deepEqual(
    important.groups.map((group) => group.labelKey),
    ['boards.priority', 'boards.otherImportant']
  )
  const suppressToken = await api('suppress', 'important', [
    { accountId: 'work', uid: 7, uidValidity: 1 }
  ])
  assert.equal(typeof suppressToken, 'string')
  assert.equal((await api('view', 'important', false)).counts.total, 2)
  assert.equal(
    (await api('view', 'pending', false)).counts.total,
    2,
    'removing from one board leaves other boards unchanged'
  )
  await api('unsuppress', 'important', suppressToken)
  assert.equal((await api('view', 'important', false)).counts.total, 3)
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

  const token = await api('complete', 'important', [{ accountId: 'work', uid: 7, uidValidity: 1 }])
  assert.equal(typeof token, 'string')
  const afterComplete = await api('view', 'important', false)
  assert.equal(afterComplete.counts.total, 2)
  const pendingStill = await api('view', 'pending', false)
  assert.equal(pendingStill.counts.total, 2, 'completing one board leaves other boards intact')
  await api('undo', 'important', token)
  assert.equal((await api('view', 'important', false)).counts.total, 3)
  console.log('Independent completion and undo preserve the other board.')

  await api('setEnabled', 'important', false)
  const disabled = await api('overview')
  assert.equal(disabled.find((board) => board.id === 'important').enabled, false)
  assert.equal(disabled.find((board) => board.id === 'important').total, 0)
  assert.equal(disabled.find((board) => board.id === 'pending').enabled, true)
  await api('setEnabled', 'important', true)
  assert.equal((await api('overview')).find((board) => board.id === 'important').total, 3)
  console.log('Board switches persist and restore counts.')

  const description = '只看需要我确认报价或交期的邮件，归到「客户确认」，按截止时间排序。'
  const proposal = await api('generate', { boardId: 'pending', description })
  assert.equal(proposal.view.counts.total, 1)
  assert.deepEqual(
    proposal.view.groups.map((group) => group.label),
    ['客户确认']
  )
  assert.equal(proposal.view.groups[0].items[0].members.length, 2)
  assert.equal(requests.length, 2, 'one probe, one rule generation')
  assert.match(JSON.stringify(requests[1]), /read-only board definition/)
  assert.match(JSON.stringify(requests[1]), /工作邮箱/)
  assert.match(JSON.stringify(requests[1]), /工作/)
  const beforeApply = await api('settings')
  assert.equal(
    beforeApply.find((board) => board.id === 'pending').description,
    '',
    'generation does not commit the board'
  )
  assert.equal((await api('view', 'pending', false)).counts.total, 2)
  await api('apply', proposal.token)
  assert.equal(
    (await api('settings')).find((board) => board.id === 'pending').description,
    description
  )
  assert.equal((await api('view', 'pending', false)).counts.total, 1)
  await assert.rejects(
    () => api('apply', proposal.token),
    /previewStale|preview has expired|预览已失效/i
  )

  aiMode = 'category'
  const categoryPreview = await api('generate', {
    boardId: 'important',
    description: '只看工作分类中的来信'
  })
  assert.equal(
    categoryPreview.view.counts.total,
    3,
    'category clauses match stored classifications'
  )
  aiMode = 'ok'
  aiMode = 'stale'
  const second = await api('generate', { boardId: 'pending', description: '只看另一个范围' })
  aiMode = 'ok'
  const third = await api('generate', { boardId: 'pending', description })
  await assert.rejects(
    () => api('apply', second.token),
    /previewStale|preview has expired|预览已失效/i
  )
  await api('setEnabled', 'pending', false)
  await api('apply', third.token)
  assert.equal((await api('settings')).find((board) => board.id === 'pending').enabled, false)
  await api('setEnabled', 'pending', true)
  assert.equal((await api('view', 'pending', false)).counts.total, 1)
  aiMode = 'bad'
  await assert.rejects(
    () => api('generate', { boardId: 'pending', description: '无法生成' }),
    /generateFailed|model could not generate|模型未能生成/
  )
  aiMode = 'ok'
  console.log(
    'AI preview is separate from applied configuration; stale and failed previews cannot apply.'
  )

  const customPreview = await api('generate', {
    description: '收集客户确认报价和交期的邮件，按截止时间排序。'
  })
  assert.equal(customPreview.newBoard, true)
  assert.equal(customPreview.definition.title, '客户确认')
  assert.equal(customPreview.definition.builtIn, false)
  assert.equal(customPreview.view.counts.total, 2)
  assert.equal(
    (await api('settings')).some((board) => board.id === customPreview.definition.id),
    false,
    'new board draft is not stored before apply'
  )
  const customSaved = await api('apply', customPreview.token)
  assert.equal(customSaved.builtIn, false)
  assert.equal(customSaved.enabled, true)
  assert.equal((await api('overview')).find((board) => board.id === customSaved.id).total, 2)
  const copied = await api('duplicate', customSaved.id)
  assert.equal(copied.enabled, false)
  assert.equal(copied.builtIn, false)
  assert.match(copied.title, /2$/)
  const orderBefore = (await api('settings')).map((board) => board.id)
  const reversed = orderBefore.slice().reverse()
  assert.deepEqual(
    (await api('reorder', reversed)).map((board) => board.id),
    reversed
  )
  await api('reorder', orderBefore)
  assert.equal(
    (await api('remove', copied.id)).some((board) => board.id === copied.id),
    false
  )
  const resetImportant = await api('resetDefault', 'important')
  assert.equal(resetImportant.description, '')
  assert.equal((await api('view', 'important', false)).counts.total, 3)
  console.log('A new custom board can be generated, previewed, saved and counted.')

  await page.evaluate(() => {
    location.hash = '#/settings/smart-boards'
  })
  await page.getByRole('heading', { name: '智能板块', exact: true }).waitFor()
  assert.equal(await page.getByRole('switch').count(), 5)
  const boardRows = page.locator('[data-smart-board-id]')
  const originalBoardOrder = await boardRows.evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-smart-board-id'))
  )
  assert.ok(originalBoardOrder.includes('important'))
  assert.ok(originalBoardOrder.includes('verification'))
  assert.equal(await page.getByRole('button', { name: /上移「|下移「/ }).count(), 0)
  const verificationHandle = page.getByRole('button', {
    name: '按住手柄拖动「验证码」调整顺序',
    exact: true
  })
  assert.equal(await verificationHandle.count(), 1)
  const hoverTarget = page.locator('[data-smart-board-id="important"]')
  const idleBackground = await hoverTarget.evaluate((row) => getComputedStyle(row).backgroundColor)
  const hoverBounds = await hoverTarget.boundingBox()
  assert.ok(hoverBounds)
  await page.mouse.move(
    hoverBounds.x + hoverBounds.width - 6,
    hoverBounds.y + hoverBounds.height / 2
  )
  const hoveredBackground = await hoverTarget.evaluate(
    (row) => getComputedStyle(row).backgroundColor
  )
  assert.notEqual(hoveredBackground, idleBackground, 'hover changes the entire board row surface')

  const handleBounds = await verificationHandle.boundingBox()
  const firstRowBounds = await boardRows.first().boundingBox()
  assert.ok(handleBounds)
  assert.ok(firstRowBounds)
  await page.mouse.move(
    handleBounds.x + handleBounds.width / 2,
    handleBounds.y + handleBounds.height / 2
  )
  await page.mouse.down()
  await page.mouse.move(firstRowBounds.x + firstRowBounds.width / 2, firstRowBounds.y + 2, {
    steps: 10
  })
  await page.mouse.up()
  await page.waitForFunction(
    () =>
      document.querySelector('[data-smart-board-id]')?.getAttribute('data-smart-board-id') ===
      'verification'
  )
  await page.evaluate((order) => window.api.smartBoards.reorder(order), originalBoardOrder)
  await page.waitForFunction(
    (order) =>
      JSON.stringify(
        Array.from(document.querySelectorAll('[data-smart-board-id]')).map((row) =>
          row.getAttribute('data-smart-board-id')
        )
      ) === JSON.stringify(order),
    originalBoardOrder
  )
  console.log(
    'Settings reorders boards from the left drag handle and applies hover to the full row.'
  )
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
  assert.equal(await page.locator('a[href="#/boards/verification"]').count(), 0)
  assert.equal(await page.locator('a[href="#/boards/pending"]').count(), 1)
  assert.equal(await page.getByText('新建板块', { exact: true }).count(), 0)
  assert.equal(await page.locator('a[href="#/category/work"]').count(), 0)
  assert.equal(await page.locator('[data-slot="sidebar"]').getByRole('switch').count(), 0)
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

  const customBoardsBefore = await page
    .getByRole('button', { name: /客户确认.*自定义板块/ })
    .count()
  await page.getByRole('button', { name: '新建板块', exact: true }).click()
  await page
    .getByRole('textbox', { name: '板块描述', exact: true })
    .fill('收集客户确认报价的邮件，按截止时间排序。')
  await page.getByRole('button', { name: '生成并预览', exact: true }).click()
  const newBoardDialog = page.getByRole('dialog')
  await newBoardDialog.getByText('预览 · 客户确认', { exact: true }).waitFor()
  await newBoardDialog.getByRole('button', { name: '保存并启用', exact: true }).click()
  await newBoardDialog.waitFor({ state: 'detached' })
  await page.waitForFunction(() => location.hash === '#/settings/smart-boards')
  assert.equal(
    await page.getByRole('button', { name: /客户确认.*自定义板块/ }).count(),
    customBoardsBefore + 1,
    'new custom board appears in settings after apply'
  )
  console.log('UI creates a custom board through settings, preview and save-and-enable.')

  await page.getByRole('button', { name: /待处理.*内置板块/ }).click()
  await page.getByRole('textbox', { name: '板块描述', exact: true }).fill(description)
  await page.getByRole('button', { name: '生成并预览', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('预览 · 待处理', { exact: true }).waitFor()
  await dialog.getByText(/覆盖 7 封收件 · 1 项符合 · 1 个分组/).waitFor()
  if (shots) {
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(shots, 'preview.png') })
  }
  assert.equal(await dialog.getByRole('button', { name: '完成', exact: true }).count(), 0)
  assert.equal(await dialog.getByTitle('在此板块完成').isDisabled(), true)
  assert.equal(
    await page.evaluate(() =>
      window.api.smartBoards
        .settings()
        .then((boards) => boards.find((board) => board.id === 'pending').description)
    ),
    description
  )
  await dialog.getByRole('button', { name: '返回编辑', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '生成并预览', exact: true }).click()
  await dialog.getByText('预览 · 待处理', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '应用板块', exact: true }).click()
  await page.waitForFunction(() => location.hash === '#/settings/smart-boards')
  await dialog.waitFor({ state: 'detached' })
  await page.evaluate(() => {
    location.hash = '#/boards/pending'
  })
  await page.getByRole('heading', { name: '客户确认', exact: true }).waitFor()
  await page.getByRole('heading', { name: '待处理（1）', exact: true }).waitFor()
  await page.getByRole('button', { name: '清除新邮件提示', exact: true }).waitFor()
  await page
    .getByText(/会话中 2 封邮件/)
    .first()
    .waitFor()
  assert.equal(await page.locator('label.drag select.no-drag').count(), 1)
  if (shots) {
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(shots, 'board.png') })
  }
  assert.equal(await page.locator('a[href="#/boards/pending"]').getAttribute('data-active'), 'true')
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

  await page.evaluate(() => {
    location.hash = '#/boards/verification'
  })
  await page.getByRole('heading', { name: '验证码（2）', exact: true }).waitFor()
  await page.locator('.verification-code-box').first().waitFor()
  const verificationUi = await page.evaluate(() => {
    const section = document.querySelector('section[aria-label="验证码"]')
    const header = section?.querySelector('header')
    const title = header?.querySelector('h1')
    const box = section?.querySelector('.verification-code-box')
    const value = box?.querySelector('.verification-code-value')
    const copy = box?.querySelector('.verification-code-copy')
    return {
      headerDrag: header?.classList.contains('drag') ?? false,
      headerSelect: header ? getComputedStyle(header).userSelect : '',
      titleSelect: title ? getComputedStyle(title).userSelect : '',
      background: box ? getComputedStyle(box).backgroundColor : '',
      value: value?.textContent ?? '',
      copyLabel: copy?.getAttribute('aria-label') ?? '',
      childCount: box?.children.length ?? 0,
      codeRight: value?.getBoundingClientRect().right ?? 0,
      copyLeft: copy?.getBoundingClientRect().left ?? 0
    }
  })
  assert.equal(verificationUi.headerDrag, true)
  assert.equal(verificationUi.headerSelect, 'none')
  assert.equal(verificationUi.titleSelect, 'none')
  assert.match(verificationUi.value, /^\d{6}$/)
  assert.equal(verificationUi.copyLabel, '复制验证码')
  assert.equal(verificationUi.childCount, 2)
  assert.ok(verificationUi.copyLeft >= verificationUi.codeRight - 1)
  assert.notEqual(verificationUi.background, 'rgba(0, 0, 0, 0)')
  if (shots) {
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(shots, 'verification.png') })
  }
  const verificationBeforeClear = await page.evaluate(() =>
    window.api.smartBoards.view('verification', false)
  )
  assert.equal(verificationBeforeClear.counts.newCount, 0, 'seeded messages have no new arrivals')
  assert.equal(
    await page.getByRole('button', { name: '清除新邮件提示', exact: true }).isDisabled(),
    true,
    'clearing arrivals is disabled when there is nothing new'
  )
  assert.equal(
    await page.evaluate(() => window.api.smartBoards.acknowledgeNewArrivals('verification')),
    false,
    'acknowledging a board without new arrivals is a no-op'
  )
  await page.getByRole('heading', { name: '验证码（2）', exact: true }).waitFor()
  await page.locator('.verification-code-box').first().waitFor()
  const verificationAfterClear = await page.evaluate(() =>
    window.api.smartBoards.view('verification', false)
  )
  assert.equal(verificationAfterClear.counts.newCount, 0)
  assert.equal(verificationAfterClear.counts.total, verificationBeforeClear.counts.total)
  assert.equal(
    await page.getByText('这个板块暂无待处理邮件。', { exact: true }).count(),
    0,
    'clearing arrival indicators keeps every board item visible'
  )
  console.log(
    'Verification board shows title count, new-arrival acknowledgement, drag region, and a unified code/copy surface.'
  )

  await page.evaluate(() => {
    location.hash = '#/mail/inbox'
  })
  const inboxCode = page.locator('.mail-list-root .verification-code-box').first()
  await inboxCode.waitFor()
  const inboxCodeSurface = await inboxCode.evaluate((box) => ({
    background: getComputedStyle(box).backgroundColor,
    value: box.querySelector('.verification-code-value')?.textContent ?? '',
    copyLabel: box.querySelector('.verification-code-copy')?.getAttribute('aria-label') ?? '',
    childCount: box.children.length
  }))
  assert.equal(inboxCodeSurface.childCount, 2)
  assert.match(inboxCodeSurface.value, /^\d{6}$/)
  assert.equal(inboxCodeSurface.copyLabel, '复制验证码')
  assert.notEqual(inboxCodeSurface.background, 'rgba(0, 0, 0, 0)')
  console.log('Inbox quick-copy uses the same unified verification-code surface.')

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
  assert.equal(persisted.settings.find((board) => board.id === 'pending').description, description)
  assert.equal(persisted.pending.counts.total, 1)
  assert.equal(persisted.overview.find((board) => board.id === 'important').total, 3)
  assert.equal(persisted.overview.find((board) => board.id === 'verification').total, 2)
  console.log('Applied rules, switches and board state survive an application restart.')

  // Stress the ordinary refresh path using an isolated mailbox with 5,000 additional messages.
  const stressDb = new Database(join(userData, 'cache.sqlite'))
  try {
    stressDb.exec('PRAGMA busy_timeout = 2000')
    const insert = stressDb.prepare(
      `INSERT INTO messages(account_id, uid_validity, uid, message_id, subject, from_address,
        date_ms, seen, body_text, fetched_at_ms, ai_priority, ai_needs_reply, is_verification, verification_code)
       VALUES ('work', 1, ?, ?, 'Synthetic history', 'history@example.test', ?, 1, ?, ?, ?, ?, ?, ?)`
    )
    stressDb.transaction(() => {
      for (let i = 0; i < 5000; i++) {
        insert.run(
          10000 + i,
          `stress-${i}`,
          now - 2 * 86400000 - i,
          'Synthetic body '.repeat(800),
          now,
          i < 800 ? 'high' : null,
          i >= 800 && i < 1300 ? 1 : null,
          i >= 1300 && i < 1450 ? 1 : 0,
          i >= 1300 && i < 1450 ? '123456' : null
        )
      }
    })()
  } finally {
    stressDb.close()
  }
  const started = Date.now()
  for (const [route, title] of [
    ['boards/important', '重要（803）'],
    ['boards/pending', '待处理（1）'],
    ['boards/verification', '验证码（152）']
  ]) {
    await reopened.evaluate((next) => {
      location.hash = `#/${next}`
    }, route)
    await reopened.getByRole('heading', { name: title, exact: true }).waitFor()
    assert.equal(await reopened.locator('main .mail-list-stage').count(), 0)
    assert.equal(await reopened.locator('main [data-slot="resizable-panel"]').count(), 2)
    await reopened.evaluate(() => {
      location.hash = '#/mail/inbox'
    })
    await reopened.locator('main .mail-list-stage').waitFor()
    assert.equal(await reopened.locator('main h1').count(), 0)
  }
  console.log(
    `5,000-message fixture: board/inbox route switches completed in ${Date.now() - started}ms.`
  )
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    for (const [accountId, uid] of [
      ['work', 10000],
      ['personal', 10001]
    ]) {
      win.webContents.send('messages:changed', {
        accountId,
        folder: 'inbox',
        received: [{ uid, uidValidity: 1 }]
      })
    }
  })
  await reopened.getByText('收到 2 封新邮件。', { exact: true }).waitFor()
  assert.equal(
    await reopened
      .locator('[data-sonner-toast]')
      .filter({ hasText: '收到 2 封新邮件。' })
      .getAttribute('data-type'),
    'info'
  )
  assert.equal(
    await reopened.locator('[data-sonner-toast]').filter({ hasText: '收到 2 封新邮件。' }).count(),
    1
  )
  assert.equal(
    await reopened
      .locator('[data-sonner-toast]')
      .filter({ hasText: '收到 2 封新邮件。' })
      .getByRole('button', { name: '继续' })
      .count(),
    0
  )
  console.log('New mail from multiple accounts produces one passive toast.')

  assert.deepEqual(errors, [])
  console.log(
    'smart boards: independent switches, preview/apply, grouping, correction, new-arrival acknowledgement and completion checks passed'
  )

  await app.close()
  app = null
  {
    const migrationDb = new Database(join(userData, 'cache.sqlite'))
    try {
      const now = Date.now()
      migrationDb.prepare("DELETE FROM board_definitions WHERE id = 'important'").run()
      migrationDb
        .prepare(
          `INSERT INTO board_definitions
            (id, title, title_key, icon, description, rule_json, enabled, position, built_in, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'important',
          'Important',
          null,
          'Bell',
          'Legacy important description',
          JSON.stringify({
            scope: 'built-in',
            include: [],
            exclude: [],
            groups: [],
            grouping: 'built-in',
            sort: 'built-in'
          }),
          1,
          9,
          0,
          4,
          now,
          now
        )
      migrationDb
        .prepare(
          `INSERT INTO board_definitions
            (id, title, title_key, icon, description, rule_json, enabled, position, built_in, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', NULL, 1, ?, 1, 1, ?, ?)`
        )
        .run('award', 'Award', 'boards.award', 'Award', 0, now, now)
      migrationDb
        .prepare(
          `INSERT OR REPLACE INTO smart_board_completions(board, account_id, message_key, batch)
           VALUES ('award', 'work', 'quote@example.test', 'legacy-award-batch')`
        )
        .run()
      migrationDb
        .prepare(
          `INSERT OR REPLACE INTO smart_board_suppressions
            (board, account_id, message_key, batch, created_at)
           VALUES ('award', 'work', 'quote@example.test', 'legacy-award-batch', ?)`
        )
        .run(now)
    } finally {
      migrationDb.close()
    }
  }

  app = await launchDesktop()
  const migratedPage = await app.firstWindow({ timeout: 15000 })
  migratedPage.setDefaultTimeout(8000)
  await migratedPage.waitForFunction(() => Boolean(window.api?.smartBoards))
  const migrated = await migratedPage.evaluate(async () => ({
    settings: await window.api.smartBoards.settings(),
    view: await window.api.smartBoards.view('important', false)
  }))
  assert.equal(
    migrated.settings.some((board) => board.id === 'award'),
    false
  )
  assert.equal(migrated.settings.filter((board) => board.id === 'important').length, 1)
  const restoredImportant = migrated.settings.find((board) => board.id === 'important')
  assert.equal(restoredImportant.builtIn, true)
  assert.equal(restoredImportant.titleKey, 'inbox.important')
  assert.equal(restoredImportant.icon, 'Flame')
  assert.equal(restoredImportant.description, 'Legacy important description')
  assert.equal(restoredImportant.revision, 4)
  assert.equal(restoredImportant.position, 0)
  assert.equal(migrated.view.counts.total, 803)
  await app.close()
  app = null

  const verifyDb = new Database(join(userData, 'cache.sqlite'))
  try {
    assert.equal(
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM smart_board_completions WHERE board = 'award'")
        .get().count,
      0
    )
    assert.equal(
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM smart_board_suppressions WHERE board = 'award'")
        .get().count,
      0
    )
  } finally {
    verifyDb.close()
  }
  console.log('Legacy award state migrates to the built-in Important board without duplicates.')

  const legacyDb = new Database(join(userData, 'cache.sqlite'))
  try {
    legacyDb.exec(`
      DELETE FROM board_definitions;
      DELETE FROM smart_board_completions;
      DELETE FROM smart_board_suppressions;
      DELETE FROM smart_board_settings;
    `)
    legacyDb.prepare("DELETE FROM board_meta WHERE key = 'legacy-smart-boards-v1'").run()
    legacyDb
      .prepare(
        `INSERT INTO smart_board_settings(board, enabled, description, rule_json, revision)
         VALUES ('important', 1, 'Legacy settings description', ?, 2)`
      )
      .run(
        JSON.stringify({
          scope: 'built-in',
          include: [],
          exclude: [],
          groups: [],
          grouping: 'built-in',
          sort: 'built-in'
        })
      )
  } finally {
    legacyDb.close()
  }

  app = await launchDesktop()
  const legacyPage = await app.firstWindow({ timeout: 15000 })
  legacyPage.setDefaultTimeout(8000)
  await legacyPage.waitForFunction(() => Boolean(window.api?.smartBoards))
  const legacyState = await legacyPage.evaluate(async () => ({
    settings: await window.api.smartBoards.settings(),
    view: await window.api.smartBoards.view('important', false)
  }))
  assert.equal(
    legacyState.settings.some((board) => board.id === 'award'),
    false
  )
  assert.equal(legacyState.settings.filter((board) => board.id === 'important').length, 1)
  const legacyImportant = legacyState.settings.find((board) => board.id === 'important')
  assert.equal(legacyImportant.builtIn, true)
  assert.equal(legacyImportant.description, 'Legacy settings description')
  assert.equal(legacyImportant.revision, 2)
  assert.equal(legacyImportant.titleKey, 'inbox.important')
  assert.equal(legacyState.view.counts.total, 803)
  await app.close()
  app = null
  console.log('Pre-2.1 settings migrate into the single built-in Important board.')
} finally {
  if (app) await app.close()
  await new Promise((resolve) => server.close(resolve))
  rmSync(dir, { recursive: true, force: true })
}
