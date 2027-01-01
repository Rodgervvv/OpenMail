#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { assetStubPlugin } from './esbuild-asset-stub.mjs'

/**
 * Offline regressions for the production AI categorization result boundary.
 *
 * The language-model SDK is replaced with scripted responses for result
 * normalization, then a second bundle exercises the real SDK against a local
 * HTTP fixture.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const NATIVE_BINDING = join(ROOT, 'node_modules/better-sqlite3/build/Release/better_sqlite3.node')
const responseQueue = []
const modelCalls = []
globalThis.__openmailAiTestQueue = responseQueue
globalThis.__openmailAiTestCalls = modelCalls
const DATABASE_DIR = mkdtempSync(join(tmpdir(), 'openmail-mail-ai-db-'))
globalThis.__openmailAiTestDatabase = join(DATABASE_DIR, 'cache.sqlite')
globalThis.__openmailAiTestDirectory = DATABASE_DIR

async function main() {
  if (process.env.OPENMAIL_ELECTRON_TEST_CHILD !== '1') {
    const electronExitCode = runWithCompatibleElectron()
    if (electronExitCode !== null) process.exit(electronExitCode)
  }
  const skipDatabase = !nativeBindingLoads()
  const result = await build({
    entryPoints: [join(ROOT, 'scripts/check-mail-ai.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    plugins: [
      assetStubPlugin(),
      {
        name: 'openmail-mail-ai-sdk-stub',
        setup(builder) {
          builder.onResolve({ filter: /^electron$/ }, () => ({
            path: 'electron',
            namespace: 'openmail-electron-stub'
          }))
          builder.onLoad({ filter: /.*/, namespace: 'openmail-electron-stub' }, () => ({
            loader: 'js',
            contents: `exports.app = {
  isPackaged: false,
  getPath: () => globalThis.__openmailAiTestDirectory
}
exports.BrowserWindow = { getAllWindows: () => [] }
exports.safeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: () => { throw new Error('unexpected key encryption in mail/AI test') },
  decryptString: () => { throw new Error('unexpected key decryption in mail/AI test') }
}`
          }))
          builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({
            path: 'better-sqlite3',
            external: true
          }))
          const path = 'ai'
          const namespace = 'openmail-mail-ai-sdk'
          builder.onResolve({ filter: /^ai$/ }, () => ({ path, namespace }))
          builder.onLoad({ filter: /.*/, namespace }, () => ({
            loader: 'js',
            contents: `
exports.generateObject = async () => {
  throw new Error('structured output must not be used')
}
exports.generateText = async (options) => {
  const response = globalThis.__openmailAiTestQueue.shift()
  if (response === undefined) throw new Error('mail/AI test response queue is empty')
  if (response instanceof Error) throw response
  globalThis.__openmailAiTestCalls.push(options)
  return {
    text: typeof response === 'string' ? response : JSON.stringify(response),
    usage: { inputTokens: 10, outputTokens: 4 }
  }
}
`
          }))
        }
      }
    ]
  })
  if (result.errors.length > 0) {
    throw new Error(result.errors.map((error) => error.text).join('\n'))
  }

  const module = { exports: {} }
  new Function(
    'module',
    'exports',
    'require',
    '__filename',
    '__dirname',
    result.outputFiles[0].text
  )(
    module,
    module.exports,
    require,
    join(ROOT, 'scripts/check-mail-ai.cjs'),
    globalThis.__openmailAiTestDatabase,
    DATABASE_DIR
  )
  const production = module.exports
  assert(typeof production.categorizeMessage === 'function', 'production categorizer is missing')

  let exitCode = 0
  try {
    await checkAiMasterGate(production)
    await checkAiApiSaveBoundary(production)
    await checkReanalysisQueue(production)
    await checkVerificationPriorityBoundary(production)
    await checkJsonResponseHandling(production)
    await checkLocalVerificationCodeExtraction(production)
    await checkVerificationResolution(production)
    await checkRealSdkJsonTransport()
    if (!skipDatabase) await checkPersistentImportantProtection(production)
    console.log(
      skipDatabase
        ? 'mail/AI: JSON prompt fallbacks, re-analysis queue, and local-verification checks passed; database checks require a compatible Electron ABI runner'
        : 'mail/AI: JSON prompt fallbacks, re-analysis queue, real transport, and verification persistence checks passed'
    )
  } catch (error) {
    exitCode = 1
    console.error(`mail/AI check failed: ${error?.stack ?? error}`)
  } finally {
    rmSync(DATABASE_DIR, { recursive: true, force: true })
  }
  process.exitCode = exitCode
}

main().catch((error) => {
  console.error(`mail/AI check runner failed: ${error?.stack ?? error}`)
  rmSync(DATABASE_DIR, { recursive: true, force: true })
  process.exitCode = 1
})

function runWithCompatibleElectron() {
  if (nativeBindingLoads()) return null
  const electron = electronExecutable()
  if (!existsSync(electron)) return null
  const result = spawnSync(electron, [fileURLToPath(import.meta.url)], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      OPENMAIL_ELECTRON_TEST_CHILD: '1'
    },
    stdio: 'inherit'
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

function electronExecutable() {
  if (process.platform === 'darwin') {
    return join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  }
  if (process.platform === 'win32') {
    return join(ROOT, 'node_modules/electron/dist/electron.exe')
  }
  return join(ROOT, 'node_modules/electron/dist/electron')
}

function nativeBindingLoads() {
  if (!existsSync(NATIVE_BINDING)) return false
  const result = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(NATIVE_BINDING)})`], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'ignore'
  })
  return !result.error && result.status === 0
}

async function checkReanalysisQueue({ CategorizeJobQueue }) {
  const queue = new CategorizeJobQueue()
  queue.enqueue({ kind: 'background', limit: 50 })
  queue.enqueue({ kind: 'background', accountId: 'account-a', limit: 100 })
  queue.enqueue({ kind: 'background', accountId: 'account-a', limit: 25 })
  queue.enqueue({
    kind: 'refs',
    refs: [
      { accountId: 'old-account', uid: 7 },
      { accountId: 'old-account', uid: 8 }
    ]
  })
  queue.enqueue({ kind: 'single', accountId: 'old-account', uid: 42 })
  queue.enqueue({ kind: 'single', accountId: 'old-account', uid: 43 })

  const first = queue.next()
  const second = queue.next()
  const refs = queue.next()
  const background = queue.next()
  assert(first?.kind === 'single' && first.uid === 42, 'first single re-analysis target was lost')
  assert(
    second?.kind === 'single' && second.uid === 43,
    'concurrent single re-analysis targets overwrote each other'
  )
  assert(
    refs?.kind === 'refs' && refs.refs.length === 2,
    'manual bulk re-analysis did not retain its exact view refs'
  )
  assert(
    background?.kind === 'background' &&
      background.limit === 100 &&
      background.accountId === undefined,
    'merged background passes changed their account/limit semantics'
  )
  assert(!queue.hasPending(), 're-analysis queue did not drain cleanly')

  const secondQueue = new CategorizeJobQueue()
  secondQueue.enqueue({ kind: 'background', accountId: 'account-a', limit: 50 })
  secondQueue.enqueue({ kind: 'background', accountId: 'account-a', limit: 75 })
  const merged = secondQueue.next()
  assert(
    merged?.kind === 'background' && merged.accountId === 'account-a' && merged.limit === 75,
    'scoped background passes did not preserve their account filter'
  )

  const clearable = new CategorizeJobQueue()
  clearable.enqueue({ kind: 'single', accountId: 'account-a', uid: 1 })
  clearable.enqueue({ kind: 'refs', refs: [{ accountId: 'account-a', uid: 2 }] })
  clearable.enqueue({ kind: 'background', limit: 10 })
  const cleared = clearable.clear()
  assert(cleared.length === 3 && !clearable.hasPending(), 'queue could not discard pending AI work')
}

async function checkVerificationPriorityBoundary({ categorizeMessage }) {
  responseQueue.push({
    language: 'English',
    summary: 'A verification code.',
    reason: 'The message delivers a sign-in code.',
    priority: 'high',
    needsReply: false,
    isVerification: true,
    verificationCode: '123456'
  })
  const verification = await categorizeMessage({
    message: sampleMessage('Your verification code is 123456.'),
    categories: [],
    allowUncategorized: true,
    model: 'test-model',
    includeVerdict: true
  })
  assert(verification.isVerification === true, 'verification verdict was not preserved')
  assert(
    verification.priority !== 'high',
    `verification mail leaked into high priority: ${verification.priority}`
  )
  assert(verification.verificationCode === '123456', 'AI verification-code field was not preserved')

  responseQueue.push(
    'Here is the result:\n```json\n' +
      JSON.stringify({
        language: 'English',
        summary: 'A fenced JSON response.',
        reason: 'The model wrapped JSON in a Markdown fence.',
        priority: 'normal',
        needsReply: false,
        isVerification: false,
        verificationCode: ''
      }) +
      '\n```'
  )
  const fenced = await categorizeMessage({
    message: sampleMessage('This response is wrapped in Markdown.'),
    categories: [],
    allowUncategorized: true,
    model: 'test-model',
    includeVerdict: true
  })
  assert(fenced.categoryId === null, 'fenced JSON category was not normalized')
  assert(fenced.priority === 'normal', 'fenced JSON priority was not parsed')

  responseQueue.push({
    language: 'English',
    summary: 'A direct request from the project owner.',
    reason: 'The sender asks for a decision today.',
    priority: 'high',
    needsReply: true,
    isVerification: false,
    verificationCode: ''
  })
  const ordinaryHighPriority = await categorizeMessage({
    message: sampleMessage('Can you approve the revised launch plan today?'),
    categories: [],
    allowUncategorized: true,
    model: 'test-model',
    includeVerdict: true
  })
  assert(
    ordinaryHighPriority.isVerification === false,
    'ordinary high-priority mail was incorrectly marked as verification'
  )
  assert(
    ordinaryHighPriority.priority === 'high',
    'non-verification mail lost its high-priority verdict'
  )

  // A model can recognize the code while contradicting its own boolean flag.
  // The production pass must still keep it out of Important.
  responseQueue.push({
    language: 'English',
    summary: 'A sign-in code.',
    reason: 'The body delivers a one-time code.',
    priority: 'high',
    needsReply: false,
    isVerification: false,
    verificationCode: '246810'
  })
  const contradictory = await categorizeMessage({
    message: sampleMessage('Use 246810 to continue.'),
    categories: [],
    allowUncategorized: true,
    model: 'test-model',
    includeVerdict: true
  })
  assert(
    contradictory.priority !== 'high',
    'model code without its verification flag leaked into high priority'
  )
}

async function checkJsonResponseHandling({
  digestBucket,
  summarizeThread,
  InvalidAiJsonResponseError,
  parseJsonObject
}) {
  const parsed = parseJsonObject(
    'Example metadata {"ignored":true}. Actual answer: {"points":["Keep braces } inside strings"]}'
  )
  assert(parsed.ignored === true, 'plain JSON object was not parsed from surrounding text')

  responseQueue.push(
    'Here is the requested object:\n```json\n' +
      JSON.stringify({
        points: ['First catch-up point', 'Second catch-up point']
      }) +
      '\n```'
  )
  const digest = await digestBucket({
    bucketLabel: 'Inbox',
    previews: [
      {
        subject: 'Fixture mail',
        from: 'sender@example.com',
        date: Date.now(),
        preview: 'Please review the launch plan.',
        seen: false
      }
    ],
    summaryLanguage: 'auto',
    model: 'test-model'
  })
  assert(digest.points.length === 2, 'bucket digest did not parse fenced JSON')

  responseQueue.push('{"points":["Open item with a {brace} inside a string","Resolved item"]}')
  const thread = await summarizeThread({
    threadKey: 'fixture-thread',
    subject: 'Fixture thread',
    messages: [
      {
        from: 'sender@example.com',
        date: Date.now(),
        body: 'Are we ready to launch?'
      }
    ],
    summaryLanguage: 'auto',
    model: 'test-model'
  })
  assert(thread.points.length === 2, 'thread summary did not parse a JSON object')

  responseQueue.push('')
  await assertRejectsWithName(
    () =>
      summarizeThread({
        threadKey: 'empty-thread',
        subject: 'Empty',
        messages: [{ from: 'sender@example.com', date: Date.now(), body: 'Hello' }],
        summaryLanguage: 'auto',
        model: 'test-model'
      }),
    InvalidAiJsonResponseError,
    'empty response'
  )

  responseQueue.push('I cannot return JSON right now.')
  await assertRejectsWithName(
    () =>
      digestBucket({
        bucketLabel: 'Inbox',
        previews: [
          {
            subject: 'Fixture mail',
            from: 'sender@example.com',
            date: Date.now(),
            preview: 'Please review.',
            seen: false
          }
        ],
        summaryLanguage: 'auto',
        model: 'test-model'
      }),
    InvalidAiJsonResponseError,
    'malformed response'
  )

  responseQueue.push({ points: [] })
  await assertRejectsWithName(
    () =>
      digestBucket({
        bucketLabel: 'Inbox',
        previews: [
          {
            subject: 'Fixture mail',
            from: 'sender@example.com',
            date: Date.now(),
            preview: 'Please review.',
            seen: false
          }
        ],
        summaryLanguage: 'auto',
        model: 'test-model'
      }),
    InvalidAiJsonResponseError,
    'schema-invalid response'
  )

  const providerError = new Error('connection refused')
  responseQueue.push(providerError)
  let surfaced
  try {
    await digestBucket({
      bucketLabel: 'Inbox',
      previews: [
        {
          subject: 'Fixture mail',
          from: 'sender@example.com',
          date: Date.now(),
          preview: 'Please review.',
          seen: false
        }
      ],
      summaryLanguage: 'auto',
      model: 'test-model'
    })
  } catch (error) {
    surfaced = error
  }
  assert(surfaced === providerError, 'provider/network errors were wrapped as invalid JSON')

  assert(
    modelCalls.length > 0 &&
      modelCalls.every(
        (call) =>
          call.system?.includes('Return ONLY one valid JSON object') &&
          call.prompt?.includes('Respond with the JSON object only')
      ),
    'JSON helpers did not send explicit plain-text JSON instructions'
  )
}

async function assertRejectsWithName(run, ErrorType, label) {
  let surfaced
  try {
    await run()
  } catch (error) {
    surfaced = error
  }
  assert(surfaced instanceof ErrorType, `${label} did not surface InvalidAiJsonResponseError`)
}

async function checkRealSdkJsonTransport() {
  const requestBodies = []
  const outputs = []
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    let body = null
    try {
      body = JSON.parse(raw)
    } catch {
      // The assertion below records an unreadable request body.
    }
    requestBodies.push({ url: request.url, body })

    const content = outputs.shift()
    if (typeof content !== 'string') {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'fixture response queue is empty' } }))
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        id: 'chatcmpl-openmail-fixture',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: 'fixture-model',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop'
          }
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      })
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

  try {
    const address = server.address()
    assert(address && typeof address === 'object', 'local AI fixture did not bind a TCP port')
    const result = await build({
      entryPoints: [join(ROOT, 'scripts/check-mail-ai-sdk.ts')],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      write: false,
      logLevel: 'silent',
      external: ['ai', '@ai-sdk/anthropic', '@ai-sdk/google', '@ai-sdk/openai-compatible'],
      plugins: [
        assetStubPlugin(),
        {
          name: 'openmail-ai-sdk-electron-stub',
          setup(builder) {
            builder.onResolve({ filter: /^electron$/ }, () => ({
              path: 'electron',
              namespace: 'openmail-electron-stub'
            }))
            builder.onLoad({ filter: /.*/, namespace: 'openmail-electron-stub' }, () => ({
              loader: 'js',
              contents: `
exports.app = { getPath: () => globalThis.__openmailAiTestDirectory }
exports.safeStorage = { isEncryptionAvailable: () => false }
`
            }))
          }
        }
      ]
    })
    if (result.errors.length > 0) {
      throw new Error(result.errors.map((error) => error.text).join('\n'))
    }

    const sdkModule = { exports: {} }
    new Function(
      'module',
      'exports',
      'require',
      '__filename',
      '__dirname',
      result.outputFiles[0].text
    )(
      sdkModule,
      sdkModule.exports,
      require,
      join(ROOT, 'scripts/check-mail-ai-sdk.cjs'),
      globalThis.__openmailAiTestDirectory
    )
    const sdk = sdkModule.exports
    const client = sdk.buildAiModel(
      {
        protocol: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        model: 'fixture-model',
        authMode: 'none',
        extraHeaders: ''
      },
      null,
      'OpenAI-compatible'
    )

    outputs.push(
      '```json\n' +
        JSON.stringify({
          language: 'English',
          summary: 'A short fixture summary.',
          reason: 'The fixture matches its explicit prompt.',
          priority: 'normal',
          needsReply: false,
          isVerification: false,
          verificationCode: ''
        }) +
        '\n```'
    )
    const verdict = await sdk.categorizeMessage({
      message: sampleMessage('Please review the fixture.'),
      categories: [],
      allowUncategorized: true,
      model: client.model,
      includeSummary: true,
      includeVerdict: true
    })
    assert(
      verdict.summary === 'A short fixture summary.' && verdict.priority === 'normal',
      'real SDK categorization failed against a plain chat-completions fixture'
    )

    outputs.push('{"points":["Digest via real SDK"]}')
    const digest = await sdk.digestBucket({
      bucketLabel: 'Inbox',
      previews: [
        {
          subject: 'Fixture mail',
          from: 'sender@example.com',
          date: Date.now(),
          preview: 'Please review.',
          seen: false
        }
      ],
      summaryLanguage: 'auto',
      model: client.model
    })
    assert(digest.points[0] === 'Digest via real SDK', 'real SDK digest did not parse the response')

    outputs.push('{"points":["Thread via real SDK"]}')
    const thread = await sdk.summarizeThread({
      threadKey: 'fixture-thread',
      subject: 'Fixture thread',
      messages: [{ from: 'sender@example.com', date: Date.now(), body: 'Hello' }],
      summaryLanguage: 'auto',
      model: client.model
    })
    assert(
      thread.points[0] === 'Thread via real SDK',
      'real SDK thread summary did not parse the response'
    )

    assert(requestBodies.length === 3, 'real SDK fixture did not receive three chat calls')
    for (const request of requestBodies) {
      assert(
        request.url === '/v1/chat/completions',
        `OpenAI-compatible request used an unexpected path: ${request.url}`
      )
      assert(
        request.body && !('response_format' in request.body),
        'OpenAI-compatible request unexpectedly sent response_format'
      )
      const messageText = Array.isArray(request.body?.messages)
        ? request.body.messages.map((message) => message?.content).join('\n')
        : ''
      assert(
        messageText.includes('Return ONLY one valid JSON object') &&
          messageText.includes('Respond with the JSON object only'),
        'plain chat request did not carry the JSON response instructions'
      )
    }

    outputs.push('This is not JSON.')
    let invalidResponse
    try {
      await sdk.summarizeThread({
        threadKey: 'invalid-thread',
        subject: 'Fixture thread',
        messages: [{ from: 'sender@example.com', date: Date.now(), body: 'Hello' }],
        summaryLanguage: 'auto',
        model: client.model
      })
    } catch (error) {
      invalidResponse = error
    }
    assert(
      invalidResponse?.name === 'InvalidAiJsonResponseError',
      'real SDK invalid response did not surface the readable JSON error'
    )
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

async function checkAiApiSaveBoundary({ saveAiApiAfterProbe }) {
  const baseCredentials = {
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1/v1',
    model: 'fixture-model',
    authMode: 'bearer',
    extraHeaders: ''
  }
  const saved = []
  const key = await saveAiApiAfterProbe(
    { ...baseCredentials, apiKey: 'fixture-key' },
    {
      getStoredApiKey: async () => null,
      probe: async () => ({ ok: true, status: 200, error: null, latencyMs: 1 }),
      save: async (credentials) => {
        saved.push(credentials)
        return credentials
      }
    }
  )
  assert(key === saved[0], 'successful AI probe did not reach the save boundary')

  let savedAfterFailure = false
  let failure
  try {
    await saveAiApiAfterProbe(
      { ...baseCredentials, apiKey: 'fixture-key' },
      {
        getStoredApiKey: async () => null,
        probe: async () => ({ ok: false, status: 401, error: 'invalid key', latencyMs: 1 }),
        save: async () => {
          savedAfterFailure = true
        }
      }
    )
  } catch (error) {
    failure = error
  }
  assert(
    failure?.message.startsWith('%i18n:errors.ai.testFailed%'),
    'probe failure did not surface'
  )
  assert(!savedAfterFailure, 'failed AI probe still persisted the endpoint')
}

async function checkAiMasterGate({
  getConfiguredAiClient,
  getUiSettings,
  initSettings,
  setAiEnabled,
  resolveAiEnabled,
  isAiConfigured,
  isAiUsable
}) {
  assert(
    resolveAiEnabled(undefined, { model: 'legacy-model' }) === true,
    'configured legacy profiles must stay enabled'
  )
  assert(
    resolveAiEnabled(undefined, null) === false,
    'unconfigured legacy profiles must default off'
  )
  assert(resolveAiEnabled(false, { model: 'legacy-model' }) === false, 'explicit off must win')
  const keylessConfig = {
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1/v1',
    model: 'local-model',
    authMode: 'none',
    extraHeaders: ''
  }
  assert(
    isAiUsable({ aiEnabled: false, aiApi: keylessConfig, hasKey: false }) === false,
    'master switch off did not disable AI usability'
  )
  assert(
    isAiUsable({ aiEnabled: true, aiApi: keylessConfig, hasKey: false }) === true,
    'enabled keyless AI was not considered usable'
  )
  assert(
    isAiConfigured({ aiApi: { ...keylessConfig, authMode: 'bearer' }, hasKey: false }) === false,
    'AI requiring a missing key was considered configured'
  )

  const settingsFile = join(globalThis.__openmailAiTestDirectory, 'settings.json')
  rmSync(settingsFile, { force: true })
  await initSettings()
  let current = await getUiSettings()
  assert(
    current.aiEnabled === false && current.aiApi === null,
    'fresh profiles must default to AI off'
  )
  let rejected = false
  try {
    await getConfiguredAiClient()
  } catch (error) {
    rejected = String(error?.message).startsWith('%i18n:errors.ai.masterDisabled%')
  }
  assert(rejected, 'disabled AI still resolved a configured client')

  const legacyConfig = {
    aiApi: {
      protocol: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:1/v1',
      model: 'legacy-model',
      authMode: 'none',
      extraHeaders: ''
    },
    encryptedApiKey: 'ZW5jcnlwdGVk',
    aiReplyPreferences: { instructions: 'Keep replies short.' },
    aiFeatures: {
      categorize: false,
      summarize: true,
      draftReplies: false,
      digest: true,
      threadSummary: false,
      rewrite: true
    }
  }
  writeFileSync(settingsFile, JSON.stringify(legacyConfig), 'utf8')
  await initSettings()
  current = await getUiSettings()
  assert(current.aiEnabled === true, 'configured legacy profile was not migrated to enabled')
  assert(current.hasKey === true, 'legacy encrypted key was lost during migration')
  assert(current.aiFeatures.categorize === false, 'legacy sub-feature settings changed')
  await setAiEnabled(false)
  current = await getUiSettings()
  assert(current.aiEnabled === false, 'master switch did not persist off')
  assert(current.aiApi?.model === 'legacy-model', 'turning AI off removed the saved endpoint')
  assert(current.hasKey === true, 'turning AI off removed the stored key marker')
  assert(
    current.aiReplyPreferences.instructions === 'Keep replies short.',
    'turning AI off changed reply instructions'
  )
  await initSettings()
  current = await getUiSettings()
  assert(current.aiEnabled === false, 'explicit off was overwritten after a restart')
  const persisted = JSON.parse(readFileSync(settingsFile, 'utf8'))
  assert(persisted.aiEnabled === false, 'explicit off was not written to settings.json')

  writeFileSync(
    settingsFile,
    JSON.stringify({
      ...legacyConfig,
      aiEnabled: true,
      encryptedApiKey: null,
      aiApi: { ...legacyConfig.aiApi, model: 'local-model', authMode: 'none' }
    }),
    'utf8'
  )
  const client = await getConfiguredAiClient()
  assert(Boolean(client.model), 'enabled AI did not resolve its configured client')
}

async function checkLocalVerificationCodeExtraction({
  extractVerificationCode,
  extractAnyVerificationCode,
  extractVerificationToken,
  repairStoredVerification
}) {
  assert(
    extractVerificationCode('Security alert', 'Your verification code is 654321.') === '654321',
    'local verification-code extraction failed'
  )
  assert(
    extractVerificationCode('Your code', 'Enter 765432 to continue.') === null,
    'keywordless body unexpectedly passed the local verification detector'
  )
  assert(
    extractAnyVerificationCode('Enter 765432 to continue.') === '765432',
    'AI-flagged verification fallback did not extract the body code'
  )
  assert(
    extractVerificationToken('Your sign-in code', 'Do not share Q7K9M2 with anyone.') === 'Q7K9M2',
    'verification mail delivered as a non-numeric token'
  )
  assert(
    extractVerificationToken('Your verification code', 'No code in this message.') === null,
    'verification keyword without a code became positive evidence'
  )
  assert(
    extractVerificationToken('Your verification code', 'Use 1234567890 to continue.') ===
      '1234567890',
    'a longer one-time passcode was truncated'
  )

  const oracleBody = `Hello Alex,

Thanks for your interest in creating an Oracle Cloud account. To create your account, please verify your email address by clicking below.

[https://signup-api.oraclecloud.com/20200828/media/emailHeader]
[https://signup.cloud.oracle.com/images/verify-email-button.png]https://signup.cloud.oracle.com?verify_email=abc&sourceType=:ow:o:p:feb:0916FreePageBannerButton

Copyright 2026 Oracle. All rights reserved.`
  assert(
    extractVerificationCode('Verify your email to create your Oracle Cloud account', oracleBody) ===
      null,
    'link-only Oracle verification mail was mistaken for a code'
  )
  assert(
    extractVerificationCode(
      'Verify your email address with Tubi',
      'To complete your registration, please verify your email by clicking the link below: https://example.com/email-assets/59e27e8415/verify'
    ) === null,
    'numbers in a verification link were treated as a code'
  )
  const oneClubBody = `Hi Alex,

Confirm your email address and create a password for your One Club account.

Set your password: https://portal.oneclub.org/login?c=oneClubToken7

Your sign-in email: alex@example.com

450 W. 31st St., 6th Floor, New York, NY 10001, USA`
  assert(
    extractVerificationCode(
      'Action Required: Verify Your Email for Your One Club Account',
      oneClubBody
    ) === null,
    'One Club link-only password setup was mistaken for a verification code'
  )
  assert(
    extractVerificationCode(
      'Your verification code',
      'Your verification code is 654321. Or open https://example.com/help/987654321'
    ) === '654321',
    'a URL token beat the real code in the body'
  )
  assert(
    extractVerificationCode('您的验证码', '有效期至 2025年1月2日。您的验证码是：\n482913') ===
      '482913',
    'a date token beat the real code'
  )
  assert(
    extractVerificationCode(
      'Tencent Meeting',
      '<html><head><meta charset="utf-8"></head><body><p>以下是您的验证码：</p><p class="verify-code">016897</p><p>2021-04-16</p></body></html>'
    ) === '016897',
    'HTML verification mail code extraction failed'
  )
  assert(
    extractVerificationCode(
      '欢迎您加入阿里大家庭',
      '登录密码已设置。登录需获取验证码，邮件不会发送验证码。'
    ) === null,
    'an onboarding password was mistaken for a one-time code'
  )

  const clearOracle = repairStoredVerification(
    'Verify your email to create your Oracle Cloud account',
    oracleBody,
    '20200828'
  )
  assert(
    clearOracle && !clearOracle.isVerification && clearOracle.verificationCode === null,
    'stored Oracle false positive was not cleared'
  )
  const clearOneClub = repairStoredVerification(
    'Action Required: Verify Your Email for Your One Club Account',
    oneClubBody,
    'oneClubToken7'
  )
  assert(
    clearOneClub && !clearOneClub.isVerification && clearOneClub.verificationCode === null,
    'stored link-only false positive was not cleared'
  )
  const repairedCode = repairStoredVerification(
    '【MasterGo】验证码',
    '欢迎使用 MasterGo，你的验证码是：\n\n976265\n\n有效期 15 分钟。',
    '20231030'
  )
  assert(
    repairedCode?.isVerification && repairedCode.verificationCode === '976265',
    'a stored date token was not repaired to the real code'
  )
  assert(
    repairStoredVerification('Security alert', 'Your verification code is 654321.', '654321') ===
      null,
    'an already-correct verification row was rewritten'
  )
  assert(
    repairStoredVerification('Your verification code', '', '424274') === null,
    'a stored code without a local body was discarded'
  )
}

async function checkVerificationResolution({ resolveVerification }) {
  const localWins = resolveVerification(
    'Security alert',
    'Your verification code is 246810.',
    false
  )
  assert(
    localWins.isVerification && localWins.verificationCode === '246810',
    'local verification evidence lost to a false model verdict'
  )

  const modelFallback = resolveVerification(
    'Sign in to your account',
    'Use 135790 to continue.',
    true
  )
  assert(
    modelFallback.isVerification && modelFallback.verificationCode === '135790',
    'model-flagged verification mail did not recover a local code'
  )
}

async function checkPersistentImportantProtection({
  applyOverlayIfNewer,
  bufferCloudOverlay,
  clearAiPriority,
  closeDb,
  drainCloudOverlayBuffer,
  getCounts,
  getMessage,
  initDb,
  listMessages,
  setAiMeta,
  setVerification,
  upsertMessages
}) {
  initDb(globalThis.__openmailAiTestDatabase)
  try {
    upsertMessages([
      fixtureMessage('verification-old', 'Security alert', 'Your verification code is 123456.'),
      fixtureMessage('ordinary-high', 'Deadline today', 'Please approve the revised launch plan.'),
      fixtureMessage(
        'ordinary-read-high',
        'Read deadline',
        'Please approve the revised launch plan.'
      )
    ])
    setVerification('test-account', 1, true, '123456')
    setAiMeta('test-account', 1, { priority: 'high', needsReply: false })
    setVerification('test-account', 2, false, null)
    setAiMeta('test-account', 2, { priority: 'high', needsReply: false })
    setVerification('test-account', 3, false, null)
    setAiMeta('test-account', 3, { priority: 'high', needsReply: false })
    initDb().prepare(`UPDATE messages SET seen = 1 WHERE uid = 3`).run()

    setAiMeta('test-account', 1, { priority: null, needsReply: true })
    assert(
      getMessage('test-account', 1)?.aiPriority === null,
      'verification mail exposed an Important priority'
    )

    clearAiPriority('test-account', 2)
    setAiMeta('test-account', 2, { priority: 'high', needsReply: false })
    assert(
      getMessage('test-account', 2)?.aiPriority === 'high',
      'ordinary high priority failed to round-trip through the store'
    )

    const important = listMessages({ important: true })
    assert(
      important.some((m) => m.uid === 2),
      'Important excluded ordinary high mail'
    )
    assert(!important.some((m) => m.uid === 1), 'Important included verification mail')
    assert(getCounts().importantUnread === 1, 'Important count did not exclude verification mail')
  } finally {
    closeDb()
  }

  // Simulate an old cache whose raw row is still verification + high. The
  // effective view must protect it before the migration normalization runs.
  const db = initDb(globalThis.__openmailAiTestDatabase)
  db.exec(`
    UPDATE messages
    SET ai_priority = 'high', is_verification = 1, verification_code = '123456'
    WHERE uid = 1
  `)
  assert(
    db
      .prepare(
        `SELECT effective_ai_priority FROM messages_effective
         WHERE uid = 1`
      )
      .get()?.effective_ai_priority === null,
    'legacy verification/high row leaked into the effective view'
  )
  assert(
    listMessages({ important: true }).every((m) => !m.isVerification),
    'legacy verification/high row leaked into Important'
  )

  db.exec(`DELETE FROM cloud_event_buffer`)
  const overlayAt = Date.now() + 1000
  db.prepare(`UPDATE messages SET categorized_at = ? WHERE uid = 1`).run(overlayAt - 2000)
  bufferCloudOverlay({
    messageId: 'verification-old',
    categoryId: null,
    aiSummary: null,
    aiPriority: 'high',
    aiNeedsReply: false,
    categorizedAt: overlayAt,
    eventId: overlayAt
  })
  assert(drainCloudOverlayBuffer() === 1, 'verification cloud overlay was not applied')
  assert(
    getMessage('test-account', 1)?.aiPriority === null,
    'buffered cloud overlay exposed verification mail'
  )

  assert(
    applyOverlayIfNewer(
      'verification-old',
      { categoryId: null, aiSummary: null, aiPriority: 'high', aiNeedsReply: false },
      overlayAt + 1000
    ),
    'direct verification cloud overlay was not applied'
  )
  assert(
    getMessage('test-account', 1)?.aiPriority === null,
    'direct cloud overlay exposed verification mail'
  )

  db.exec(`DELETE FROM cloud_event_buffer`)
  bufferCloudOverlay({
    messageId: 'ordinary-high',
    categoryId: null,
    aiSummary: null,
    aiPriority: 'high',
    aiNeedsReply: false,
    categorizedAt: overlayAt + 2000,
    eventId: overlayAt + 2000
  })
  assert(drainCloudOverlayBuffer() === 1, 'ordinary cloud overlay was not applied')
  assert(
    getMessage('test-account', 2)?.aiPriority === 'high',
    'ordinary high-priority cloud overlay was lost'
  )
  closeDb()
}

function fixtureMessage(messageId, subject, bodyText) {
  const isVerification = messageId === 'verification-old'
  return {
    accountId: 'test-account',
    uidValidity: 1,
    uid: messageId === 'verification-old' ? 1 : messageId === 'ordinary-high' ? 2 : 3,
    messageId,
    subject,
    from: { name: 'Fixture Sender', address: 'sender@example.com' },
    to: [{ name: null, address: 'dummy@example.com' }],
    cc: [],
    dateMs: Date.now(),
    flags: [],
    snippet: bodyText,
    isVerification,
    verificationCode: isVerification ? '123456' : null,
    bodyText,
    bodyHtml: null,
    inlineAttachments: [],
    // Any non-null value marks the row as AI-reviewed in production.
    categorizedAt: Date.now()
  }
}

function sampleMessage(bodyText) {
  return {
    accountId: 'test-account',
    folder: 'inbox',
    uid: 1,
    uidValidity: 1,
    messageId: '<mail-ai-regression@example.com>',
    subject: 'Regression fixture',
    from: { name: 'Fixture Sender', address: 'sender@example.com' },
    to: [{ name: null, address: 'dummy@example.com' }],
    cc: [],
    date: Date.now(),
    flags: [],
    seen: false,
    flagged: false,
    snippet: bodyText,
    isVerification: false,
    verificationCode: null,
    categoryId: null,
    aiSummary: null,
    aiPriority: null,
    aiNeedsReply: null,
    categorizedAt: null,
    archivedAt: null,
    completedAt: null,
    inReplyTo: null,
    threadKey: '<mail-ai-regression@example.com>',
    bodyText,
    bodyHtml: null,
    inlineAttachments: []
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}
