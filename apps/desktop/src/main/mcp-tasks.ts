import { randomUUID } from 'node:crypto'
import type { McpTaskView } from '../shared/mcp'
import { getTaskView, upsertTaskView } from './mcp-store'

type LiveTask = {
  controller: AbortController
  pauseRequested: boolean
  resumeWaiters: (() => void)[]
}

const live = new Map<string, LiveTask>()

function touch(id: string, patch: Partial<Omit<McpTaskView, 'id'>>): McpTaskView {
  const current = getTaskView(id)
  if (!current) throw new Error('MCP task not found')
  const next: McpTaskView = { ...current, ...patch, updatedAt: Date.now() }
  upsertTaskView(next)
  return next
}

export function getLiveTaskController(taskId: string): AbortController | null {
  return live.get(taskId)?.controller ?? null
}

export async function runTrackedTask<T>(params: {
  taskId?: string
  clientId: string
  tool: string
  message: string
  total?: number | null
  checkAccess: () => void
  run: (ctx: {
    signal: AbortSignal
    progress: (done: number, total?: number | null, message?: string) => void
    checkpoint: () => Promise<void>
  }) => Promise<T>
}): Promise<{ task: McpTaskView; result: T | null; aborted: boolean }> {
  const taskId = params.taskId ?? randomUUID()
  const now = Date.now()
  const existing = params.taskId ? getTaskView(taskId, params.clientId) : null
  if (params.taskId && !existing) throw new Error('MCP task not found')
  const controller = new AbortController()
  const state: LiveTask = { controller, pauseRequested: false, resumeWaiters: [] }
  live.set(taskId, state)
  upsertTaskView({
    id: taskId,
    clientId: params.clientId,
    tool: params.tool,
    status: 'running',
    progress: existing?.progress ?? 0,
    total: params.total ?? existing?.total ?? null,
    message: params.message,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  })

  const assertActive = (): void => {
    params.checkAccess()
    const row = getTaskView(taskId, params.clientId)
    if (!row || row.status === 'cancelled') {
      controller.abort(new Error('Task was cancelled'))
      throw new Error('Task was cancelled')
    }
    if (controller.signal.aborted) {
      throw controller.signal.reason instanceof Error
        ? controller.signal.reason
        : new Error('Task aborted')
    }
  }

  const checkpoint = async (): Promise<void> => {
    while (state.pauseRequested) {
      assertActive()
      await new Promise<void>((resolve) => {
        state.resumeWaiters.push(resolve)
      })
    }
    assertActive()
  }

  try {
    const result = await params.run({
      signal: controller.signal,
      progress: (done, total, message) => {
        touch(taskId, {
          progress: Math.max(0, Math.round(done)),
          ...(total !== undefined ? { total } : {}),
          ...(message !== undefined ? { message } : {})
        })
      },
      checkpoint
    })
    assertActive()
    const finalTask = touch(taskId, { status: 'completed', message: params.message })
    return { task: finalTask, result, aborted: false }
  } catch (error) {
    const row = getTaskView(taskId, params.clientId)
    const message = error instanceof Error ? error.message : String(error)
    if (row?.status === 'cancelled' || controller.signal.aborted) {
      touch(taskId, { status: 'cancelled', message: row?.message || message })
      return {
        task: getTaskView(taskId, params.clientId) as McpTaskView,
        result: null,
        aborted: true
      }
    }
    touch(taskId, { status: 'failed', message: message.slice(0, 500) })
    throw error
  } finally {
    for (const resolve of state.resumeWaiters) resolve()
    live.delete(taskId)
  }
}

export function controlTrackedTask(
  taskId: string,
  clientId: string | undefined,
  action: 'pause' | 'resume' | 'cancel',
  message?: string
): McpTaskView {
  const task = getTaskView(taskId, clientId)
  if (!task) throw new Error('MCP task not found')
  const state = live.get(taskId)
  if (action === 'cancel') {
    if (state) {
      state.pauseRequested = false
      state.controller.abort(new Error('Task cancelled'))
      for (const resolve of state.resumeWaiters) resolve()
    }
    return touch(taskId, { status: 'cancelled', message: message || 'Cancelled' })
  }
  if (
    !state ||
    task.status === 'completed' ||
    task.status === 'cancelled' ||
    task.status === 'failed'
  ) {
    throw new Error('Only a running or paused task can be paused or resumed')
  }
  if (action === 'pause') {
    state.pauseRequested = true
    return touch(taskId, { status: 'paused', message: message || 'Paused by client' })
  }
  state.pauseRequested = false
  const waiters = state.resumeWaiters.splice(0)
  for (const resolve of waiters) resolve()
  return touch(taskId, { status: 'running', message: message || 'Resumed' })
}

export function pauseAllLiveTasks(message: string): void {
  for (const [id, state] of live) {
    const task = getTaskView(id)
    if (!task || task.status !== 'running') continue
    state.pauseRequested = true
    touch(id, { status: 'paused', message })
  }
}

export function resumeAllLiveTasks(message: string): void {
  for (const [, state] of live) {
    if (!state.pauseRequested) continue
    state.pauseRequested = false
    for (const resolve of state.resumeWaiters.splice(0)) resolve()
  }
  for (const [id, state] of live) {
    if (state.pauseRequested) continue
    const task = getTaskView(id)
    if (task?.status === 'paused') touch(id, { status: 'running', message })
  }
}

export function abortAllLiveTasks(message: string): void {
  for (const [id, state] of live) {
    state.pauseRequested = false
    state.controller.abort(new Error(message))
    for (const resolve of state.resumeWaiters.splice(0)) resolve()
    const task = getTaskView(id)
    if (task && (task.status === 'running' || task.status === 'paused')) {
      touch(id, { status: 'cancelled', message })
    }
  }
}

export function abortLiveTasksForClient(clientId: string, message: string): void {
  for (const [id, state] of live) {
    const task = getTaskView(id, clientId)
    if (!task) continue
    state.pauseRequested = false
    state.controller.abort(new Error(message))
    for (const resolve of state.resumeWaiters.splice(0)) resolve()
    touch(id, { status: 'cancelled', message })
  }
}
