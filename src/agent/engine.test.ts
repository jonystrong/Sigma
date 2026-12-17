import type { AgentEvent } from '../core/types'
import type { MockTurn } from '../model/mock'
import type { ModelClient } from '../model/types'
import type { ToolSpec } from '../tools/types'
import type { EngineEvent } from './types'
import { Buffer } from 'node:buffer'
// @env node
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MockModelClient } from '../model/mock'
import { groupSessionFile, saveSession } from '../session/store'
import { createSession } from '../session/types'
import { defineTool } from '../tools/registry'
import { writeFileTool } from '../tools/write-file'
import { createAgentEngine } from './engine'

function fakeTool(name: string, requiredPermission: ToolSpec['requiredPermission'], output: string): ToolSpec {
  return defineTool({
    name,
    description: `fake ${name}`,
    schema: z.object({
      path: z.string(),
    }),
    requiredPermission,
    async execute(input) {
      return { output: `${output}:${input.path}` }
    },
  })
}

async function makeEngine(script: MockTurn[], toolSpecs: ToolSpec[] = []) {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-'))
  const events: EngineEvent[] = []
  const engine = await createAgentEngine({
    cwd: dir,
    sessionsDir: dir,
    configPath: join(dir, 'config.json'),
    credentialsPath: join(dir, 'credentials.json'),
    modelClient: new MockModelClient(script),
    toolSpecs,
    deferredToolSpecs: [],
  })
  const unsubscribe = engine.onEvent((event) => {
    events.push(event)
  })
  return {
    engine,
    events,
    dir,
    unsubscribe,
    waitFor: async (predicate: (event: EngineEvent) => boolean): Promise<EngineEvent> => {
      await vi.waitFor(() => {
        expect(events.some(predicate)).toBe(true)
      })
      return events.find(predicate) as EngineEvent
    },
  }
}

async function makeEngineWithClient(client: ModelClient, cwd: string) {
  const events: EngineEvent[] = []
  const engine = await createAgentEngine({
    cwd,
    sessionsDir: cwd,
    configPath: join(cwd, 'config.json'),
    credentialsPath: join(cwd, 'credentials.json'),
    modelClient: client,
    toolSpecs: [],
    deferredToolSpecs: [],
  })
  engine.onEvent((event) => {
    events.push(event)
  })
  return { engine, events }
}

describe('agentEngine', () => {
  it('streams a text-only turn and persists the session', async () => {
    const { engine, events, dir } = await makeEngine([
      { text: '你好' },
    ])

    const result = await engine.sendMessage('打个招呼')

    expect(result.ok).toBe(true)
    expect(events[0]).toMatchObject({ type: 'user-message', text: '打个招呼' })
    expect(events[0]).toHaveProperty('sessionId')
    expect(events.some(e => e.type === 'agent-event' && e.event.type === 'text_delta')).toBe(true)
    expect(events.some(e => e.type === 'busy' && e.busy === true)).toBe(true)
    expect(events.some(e => e.type === 'busy' && e.busy === false)).toBe(true)
    expect(events.filter(e => e.type === 'busy')).toHaveLength(2)

    const snapshot = engine.snapshot()
    expect(snapshot.messageCount).toBe(2)
    expect(snapshot.mode).toBe('workspaceWrite')

    const sessionFile = await readFile(join(dir, `${snapshot.sessionId}.json`), 'utf8')
    expect(sessionFile).toContain('打个招呼')
  })

  it('runs workspace tools without prompting and emits tool status events', async () => {
    const { engine, events } = await makeEngine(
      [
        {
          toolUse: {
            id: 't1',
            name: 'writer',
            input: { path: 'a.txt' },
          },
        },
        { text: 'done' },
      ],
      [
        fakeTool('writer', 'workspaceWrite', 'wrote'),
      ],
    )

    const result = await engine.sendMessage('写文件')

    expect(result.ok).toBe(true)
    const agentEvents = events
      .filter(e => e.type === 'agent-event')
      .map(e => (e.type === 'agent-event'
        ? e.event
        : null))
    expect(agentEvents.some(a => a?.type === 'tool_result' && !a.isError)).toBe(true)
    expect(events.some(e => e.type === 'turn-end')).toBe(true)
  })

  it('emits file-change events from tool metadata', async () => {
    const writer = defineTool({
      name: 'writer',
      description: 'fake writer with change meta',
      schema: z.object({
        path: z.string(),
      }),
      requiredPermission: 'workspaceWrite',
      async execute(input) {
        return {
          output: 'ok',
          meta: {
            change: {
              path: input.path,
              before: 'old\n',
              after: 'new\n',
              status: 'modified',
            },
          },
        }
      },
    })
    const { engine, events } = await makeEngine([
      {
        toolUse: {
          id: 'fc1',
          name: 'writer',
          input: { path: 'a.txt' },
        },
      },
      { text: 'done' },
    ], [writer])

    await engine.sendMessage('写文件')

    expect(events.find(e => e.type === 'file-change')).toMatchObject({
      type: 'file-change',
      toolUseId: 'fc1',
      change: {
        path: 'a.txt',
        before: 'old\n',
        after: 'new\n',
        status: 'modified',
      },
    })
  })

  it('aggregates repeated edits of the same file into one change record', async () => {
    const writer = defineTool({
      name: 'writer',
      description: 'fake writer with change meta',
      schema: z.object({
        path: z.string(),
        before: z.string(),
        after: z.string(),
      }),
      requiredPermission: 'workspaceWrite',
      async execute(input) {
        return {
          output: 'ok',
          meta: {
            change: {
              path: input.path,
              before: input.before,
              after: input.after,
              status: 'modified',
            },
          },
        }
      },
    })
    const { engine } = await makeEngine([
      {
        toolUse: {
          id: 'edit-1',
          name: 'writer',
          input: { path: 'a.txt', before: 'v0\n', after: 'v1\n' },
        },
      },
      {
        toolUse: {
          id: 'edit-2',
          name: 'writer',
          input: { path: 'a.txt', before: 'v1\n', after: 'v2\n' },
        },
      },
      { text: 'done' },
    ], [writer])

    await engine.sendMessage('连续编辑同一文件')
    const sessionId = engine.snapshot().sessionId
    await vi.waitFor(async () => {
      expect(await engine.listFileChanges(sessionId)).toHaveLength(1)
    })

    const records = await engine.listFileChanges(sessionId)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      path: 'a.txt',
      before: 'v0\n',
      after: 'v2\n',
      toolUseId: 'edit-2',
      status: 'modified',
    })
  })

  it('keeps change records isolated between conversations', async () => {
    const writer = defineTool({
      name: 'writer',
      description: 'fake writer with change meta',
      schema: z.object({
        path: z.string(),
      }),
      requiredPermission: 'workspaceWrite',
      async execute(input) {
        return {
          output: 'ok',
          meta: {
            change: {
              path: input.path,
              before: '',
              after: 'new\n',
              status: 'created',
            },
          },
        }
      },
    })
    const { engine } = await makeEngine([
      {
        toolUse: {
          id: 'a-1',
          name: 'writer',
          input: { path: 'a.txt' },
        },
      },
      { text: 'done' },
      {
        toolUse: {
          id: 'b-1',
          name: 'writer',
          input: { path: 'b.txt' },
        },
      },
      { text: 'done' },
    ], [writer])

    await engine.sendMessage('会话A写文件')
    const sessionA = engine.snapshot().sessionId
    await vi.waitFor(async () => {
      expect(await engine.listFileChanges(sessionA)).toHaveLength(1)
    })

    await engine.newSession()
    const sessionB = engine.snapshot().sessionId
    expect(sessionB).not.toBe(sessionA)
    await engine.sendMessage('会话B写文件')
    await vi.waitFor(async () => {
      expect(await engine.listFileChanges(sessionB)).toHaveLength(1)
    })

    expect((await engine.listFileChanges(sessionA)).map(item => item.path)).toEqual(['a.txt'])
    expect((await engine.listFileChanges(sessionB)).map(item => item.path)).toEqual(['b.txt'])
  })

  it('persists file changes per session and survives an engine restart', async () => {
    const writer = defineTool({
      name: 'writer',
      description: 'fake writer with change meta',
      schema: z.object({
        path: z.string(),
      }),
      requiredPermission: 'workspaceWrite',
      async execute(input) {
        return {
          output: 'ok',
          meta: {
            change: {
              path: input.path,
              before: 'old\n',
              after: 'new\n',
              status: 'modified',
            },
          },
        }
      },
    })
    const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-changes-'))
    const mk = async (): Promise<ReturnType<typeof createAgentEngine>> => createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath: join(dir, 'config.json'),
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: new MockModelClient([
        {
          toolUse: {
            id: 'fc1',
            name: 'writer',
            input: { path: 'a.txt' },
          },
        },
        { text: 'done' },
      ]),
      toolSpecs: [writer],
      deferredToolSpecs: [],
    })

    const first = await mk()
    await first.sendMessage('写文件')
    const sessionId = first.snapshot().sessionId

    const records = await first.listFileChanges(sessionId)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      sessionId,
      toolUseId: 'fc1',
      path: 'a.txt',
      before: 'old\n',
      after: 'new\n',
      status: 'modified',
    })
    expect(records[0]!.id).toBe(`${sessionId}-file-${encodeURIComponent('a.txt')}`)

    // 新引擎实例(模拟重启)仍能按会话读到同一批记录
    const second = await mk()
    const restored = await second.listFileChanges(sessionId)
    expect(restored).toHaveLength(1)
    expect(restored[0]!.id).toBe(records[0]!.id)

    // 清空后不再返回记录
    await second.clearFileChanges(sessionId)
    expect(await second.listFileChanges(sessionId)).toHaveLength(0)

    // 删除会话同样清掉其变更记录
    const third = await mk()
    await third.sendMessage('再写一次')
    const otherId = third.snapshot().sessionId
    expect(await third.listFileChanges(otherId)).toHaveLength(1)
    await third.removeSession(otherId)
    expect(await third.listFileChanges(otherId)).toHaveLength(0)
  })

  it('routes dangerous tools through permission-request and honors denial', async () => {
    const { engine, events } = await makeEngine(
      [
        {
          toolUse: {
            id: 'd1',
            name: 'danger',
            input: { path: 'x' },
          },
        },
        { text: '跳过了' },
      ],
      [
        fakeTool('danger', 'dangerFullAccess', 'ran'),
      ],
    )

    const pending = engine.sendMessage('执行危险操作')
    const requestEvent = await vi.waitFor(async () => {
      const found = events.find(e => e.type === 'permission-request')
      if (!found)
        throw new Error('waiting for permission-request')
      return found
    })
    const requestId = (requestEvent as Extract<EngineEvent, { type: 'permission-request' }>).requestId

    engine.resolvePermission(requestId, false)
    const result = await pending

    expect(result.ok).toBe(true)
    const agentEvents = events
      .filter(e => e.type === 'agent-event')
      .map(e => (e.type === 'agent-event'
        ? e.event
        : null))
    expect(agentEvents.some(a => a?.type === 'tool_result' && a.isError)).toBe(true)
  })

  it('injectMessage appends a user message into a running turn without interrupting it', async () => {
    const { engine, events } = await makeEngine(
      [
        {
          toolUse: {
            id: 'p1',
            name: 'danger',
            input: { path: 'x' },
          },
        },
        { text: '完成' },
      ],
      [
        fakeTool('danger', 'dangerFullAccess', 'ran'),
      ],
    )

    const pending = engine.sendMessage('执行任务')
    const requestEvent = await vi.waitFor(async () => {
      const found = events.find(e => e.type === 'permission-request')
      if (!found)
        throw new Error('waiting for permission-request')
      return found
    })
    const requestId = (requestEvent as Extract<EngineEvent, { type: 'permission-request' }>).requestId

    // 回合挂在权限确认上:此刻注入一条补充消息,不打断当前任务
    const injected = await engine.injectMessage('补充:只处理 x')
    expect(injected.ok).toBe(true)
    expect(events.some(e => e.type === 'user-message' && e.injected === true)).toBe(true)

    engine.resolvePermission(requestId, true)
    const result = await pending
    expect(result.ok).toBe(true)

    const texts = engine.history()
      .flatMap(m => m.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text))
    expect(texts).toContain('补充:只处理 x')

    // 回合已结束:空闲会话注入被拒绝
    const idle = await engine.injectMessage('再来一条')
    expect(idle.ok).toBe(false)
  })

  it('manages the user model list persistently', async () => {
    const { engine, dir } = await makeEngine([])

    await engine.addModel('glm-4.6')
    await engine.switchModel('glm-4.6')
    expect(engine.getModels().models).toContain('glm-4.6')
    expect(engine.snapshot().model).toBe('glm-4.6')

    await engine.removeModel('glm-4.6')
    expect(engine.getModels().models).not.toContain('glm-4.6')

    const configRaw = await readFile(join(dir, 'config.json'), 'utf8')
    expect(configRaw).toContain('"model": "glm-4.6"')
  })

  it('saveCredentials marks auth configured and writes the file', async () => {
    const { engine, dir } = await makeEngine([])

    expect(engine.snapshot().authConfigured).toBe(false)
    await engine.saveCredentials({ authToken: 'sk-token', baseURL: 'https://gw.example.com/api/anthropic' })

    expect(engine.snapshot().authConfigured).toBe(true)
    expect(engine.snapshot().credentialSource).toBe('credentials.json')
    const raw = await readFile(join(dir, 'credentials.json'), 'utf8')
    expect(raw).toContain('sk-token')
  })

  it('setCredentialsPath switches the file, persists it and rejects bad paths', async () => {
    const { engine, dir } = await makeEngine([])
    expect(engine.snapshot().credentialsPath).toBe(join(dir, 'credentials.json'))

    const other = join(await mkdtemp(join(tmpdir(), 'sigma-cred-')), 'cred.json')
    await writeFile(other, JSON.stringify({ authToken: 'sk-other', baseURL: 'https://gw.example.com/api/anthropic' }), 'utf8')
    await engine.setCredentialsPath(other)

    expect(engine.getCredentialsPath()).toBe(other)
    expect(engine.snapshot().credentialsPath).toBe(other)
    expect(engine.snapshot().authConfigured).toBe(true)
    const saved = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')) as { credentialsPath?: string }
    expect(saved.credentialsPath).toBe(other)

    // 路径无效时保持原值不变
    await expect(engine.setCredentialsPath(join(dir, 'missing.json'))).rejects.toThrow(/找不到凭证文件/)
    expect(engine.getCredentialsPath()).toBe(other)
  })

  it('setGroupMeta stores group name/pin in config.json and clears on null', async () => {
    const { engine } = await makeEngine([])
    const key = 'D:\\work\\demo'

    let meta = await engine.setGroupMeta(key, { name: '  演示组 ', pinnedAt: 100 })
    expect(meta[key]).toEqual({ name: '演示组', pinnedAt: 100 })
    expect(engine.getGroupMeta()[key]).toEqual({ name: '演示组', pinnedAt: 100 })

    // 只保留名字(取消置顶)时不丢名字
    meta = await engine.setGroupMeta(key, { name: '演示组' })
    expect(meta[key]).toEqual({ name: '演示组' })

    meta = await engine.setGroupMeta(key, null)
    expect(meta[key]).toBeUndefined()
  })

  it('newSession resets and resumeSession restores', async () => {
    const { engine, events, dir } = await makeEngine([
      { text: '第一轮' },
    ])

    await engine.sendMessage('第一问')
    const firstId = engine.snapshot().sessionId

    await engine.newSession()
    const newId = engine.snapshot().sessionId
    expect(newId).not.toBe(firstId)
    expect(engine.snapshot().messageCount).toBe(0)
    expect(events.some(e => e.type === 'session-changed')).toBe(true)

    // 新建会话立即落盘并带 cwd:侧栏按目录分组,没有文件就出不来新组
    const listed = await engine.listSessions()
    expect(listed.find(s => s.id === newId)?.cwd).toBe(dir)
    expect(listed.find(s => s.id === newId)?.messageCount).toBe(0)

    await engine.resumeSession(firstId)
    expect(engine.snapshot().sessionId).toBe(firstId)
    expect(engine.snapshot().messageCount).toBe(2)

    await expect(engine.resumeSession('ghost-id')).rejects.toThrow(/找不到会话/)
    expect(join(dir, `${firstId}.json`)).toBeTruthy()

    // 新建组:传 cwd 先切目录,新会话归属新目录,旧会话不动
    const otherDir = await mkdtemp(join(tmpdir(), 'sigma-engine-group-'))
    await engine.newSession(otherDir)
    expect(engine.snapshot().cwd).toBe(otherDir)
    // 主进程文件浏览/终端读取 engine.cwd,必须随活动会话目录动态变化
    expect(engine.cwd).toBe(otherDir)
    const grouped = await engine.listSessions()
    expect(grouped.find(s => s.id === engine.snapshot().sessionId)?.cwd).toBe(otherDir)
    expect(grouped.find(s => s.id === firstId)?.cwd).toBe(dir)

    // 切回旧会话目录后 engine.cwd 也要跟着回退
    await engine.resumeSession(firstId)
    expect(engine.cwd).toBe(dir)
    expect(engine.snapshot().cwd).toBe(dir)
  })

  it('不同工作组的会话各自持有 cwd/分支/系统提示词,互不串台', async () => {
    // 捕获每次模型请求的 system,验证提示词里的目录与 git 快照属于会话自己的组
    const systems: string[] = []
    const capturingClient: ModelClient = {
      async* stream(req) {
        systems.push(req.system)
        yield { type: 'text_delta', text: 'ok' }
        yield {
          type: 'usage',
          usage: { inputTokens: 10, outputTokens: 5 },
        }
        yield { type: 'message_stop' }
      },
    }
    const dirA = await mkdtemp(join(tmpdir(), 'sigma-iso-A-'))
    const dirB = await mkdtemp(join(tmpdir(), 'sigma-iso-B-'))
    await writeFile(join(dirA, 'AGENTS.md'), '来自 A 组的专属指令')
    await writeFile(join(dirB, 'AGENTS.md'), '来自 B 组的专属指令')
    const { engine } = await makeEngineWithClient(capturingClient, dirA)

    // A 组会话:提示词含 A 目录与 A 的指令文件
    await engine.sendMessage('在 A 组提问')
    const idA = engine.snapshot().sessionId
    expect(systems[0]).toContain(dirA)
    expect(systems[0]).toContain('来自 A 组的专属指令')
    expect(systems[0]).not.toContain('来自 B 组的专属指令')

    // 新建 B 组会话:提示词切到 B 目录与 B 的指令文件,不带 A 的
    await engine.newSession(dirB)
    const idB = engine.snapshot().sessionId
    expect(idB).not.toBe(idA)
    await engine.sendMessage('在 B 组提问')
    expect(systems[1]).toContain(dirB)
    expect(systems[1]).toContain('来自 B 组的专属指令')
    expect(systems[1]).not.toContain('来自 A 组的专属指令')

    // snapshot/cwdOf 按指定会话返回各自目录,而不是全局 currentCwd
    expect(engine.snapshot(idA).cwd).toBe(dirA)
    expect(engine.snapshot(idB).cwd).toBe(dirB)
    expect(engine.cwdOf(idA)).toBe(dirA)
    expect(engine.cwdOf(idB)).toBe(dirB)

    // 切回 A 继续对话:它的 systemPrompt 仍是 A 的,不因曾去过 B 而串组
    await engine.resumeSession(idA)
    await engine.sendMessage('回到 A 组再问')
    expect(systems[2]).toContain(dirA)
    expect(systems[2]).toContain('来自 A 组的专属指令')
    expect(systems[2]).not.toContain('来自 B 组的专属指令')
  })

  it('switching sessions does not abort the in-flight turn and keeps events scoped by session', async () => {
    // 可控模型流:每回合先吐一个 token,再等待测试放行;流中断信号单独记录。
    const gates: Array<() => void> = []
    const aborted: boolean[] = []
    const gatedClient: ModelClient = {
      async* stream(req) {
        const idx = gates.length
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        gates.push(release)
        const delta: AgentEvent = { type: 'text_delta', text: `chunk-${idx}` }
        yield delta
        await gate
        if (req.signal?.aborted)
          aborted[idx] = true
        const stop: AgentEvent = { type: 'message_stop' }
        yield stop
      },
    }

    const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-switch-'))
    const events: EngineEvent[] = []
    const engine = await createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath: join(dir, 'config.json'),
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: gatedClient,
      toolSpecs: [],
      deferredToolSpecs: [],
    })
    engine.onEvent(event => events.push(event))

    // 会话 A 发起并在首个 token 后挂起
    const sendingA = engine.sendMessage('会话A的提问')
    const sessionA = engine.snapshot().sessionId
    await vi.waitFor(() => {
      expect(gates.length).toBe(1)
    })

    // 切到新会话:不应中断 A
    await engine.newSession()
    const sessionB = engine.snapshot().sessionId
    expect(sessionB).not.toBe(sessionA)
    expect(engine.runningSessions()).toContain(sessionA)

    // A 仍在跑;放行后正常完成,且未被中断
    gates[0]!()
    const resultA = await sendingA
    expect(resultA.ok).toBe(true)
    expect(aborted[0]).toBeFalsy()
    expect(engine.runningSessions()).not.toContain(sessionA)

    // A 的所有事件都带 A 的 sessionId,不串进 B
    const aEvents = events.filter(e => 'sessionId' in e && e.sessionId === sessionA)
    expect(aEvents.some(e => e.type === 'user-message')).toBe(true)
    expect(aEvents.some(e => e.type === 'agent-event' && e.event.type === 'text_delta')).toBe(true)
    expect(events.some(e => e.type === 'focus-changed' && e.sessionId === sessionB)).toBe(true)

    // 切回 A:复用内存态,消息数与完成前一致
    await engine.resumeSession(sessionA)
    expect(engine.snapshot().sessionId).toBe(sessionA)
    expect(engine.snapshot().messageCount).toBe(2)
  })

  it('caps concurrent sessions at three and reports limitReached', async () => {
    const gates: Array<() => void> = []
    const gatedClient: ModelClient = {
      async* stream() {
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        gates.push(release)
        yield { type: 'text_delta', text: 'x' }
        await gate
        yield { type: 'message_stop' }
      },
    }
    const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-limit-'))
    const events: EngineEvent[] = []
    const engine = await createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath: join(dir, 'config.json'),
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: gatedClient,
      toolSpecs: [],
      deferredToolSpecs: [],
    })
    engine.onEvent(event => events.push(event))

    const pending: Array<Promise<unknown>> = []
    for (let i = 0; i < 3; i++) {
      if (i > 0)
        await engine.newSession()
      pending.push(engine.sendMessage(`第${i}个会话`))
    }
    await vi.waitFor(() => {
      expect(gates.length).toBe(3)
    })
    expect(engine.runningSessions()).toHaveLength(3)

    // 第 4 个会话发起被拒,并给出提示
    await engine.newSession()
    const blocked = await engine.sendMessage('第4个会话')
    expect(blocked.ok).toBe(false)
    if (blocked.ok)
      throw new Error('expected limit reached')
    expect(blocked.limitReached).toBe(true)
    expect(events.some(e => e.type === 'notice' && e.level === 'warn')).toBe(true)

    gates.forEach(release => release())
    await Promise.all(pending)
    expect(engine.runningSessions()).toHaveLength(0)
  })

  it('aborts only the targeted session, leaving other running sessions untouched', async () => {
    const gates: Array<() => void> = []
    const gatedClient: ModelClient = {
      async* stream(req) {
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        gates.push(release)
        yield { type: 'text_delta', text: 'x' }
        // 放行或中断任一发生即结束流;中断时不补 message_stop,按契约丢弃半截
        await Promise.race([
          gate,
          new Promise<void>((resolve) => {
            req.signal?.addEventListener('abort', () => resolve(), { once: true })
          }),
        ])
        if (req.signal?.aborted)
          return
        yield { type: 'message_stop' }
      },
    }
    const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-abort-'))
    const engine = await createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath: join(dir, 'config.json'),
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: gatedClient,
      toolSpecs: [],
      deferredToolSpecs: [],
    })

    const a = engine.sendMessage('A')
    const sessionA = engine.snapshot().sessionId
    await vi.waitFor(() => expect(gates.length).toBe(1))
    await engine.newSession()
    const b = engine.sendMessage('B')
    const sessionB = engine.snapshot().sessionId
    await vi.waitFor(() => expect(gates.length).toBe(2))

    // 只中断 A,B 仍在运行
    engine.abort(sessionA)
    const resultA = await a
    expect(resultA.ok).toBe(false)
    expect(engine.runningSessions()).toContain(sessionB)
    expect(engine.runningSessions()).not.toContain(sessionA)

    gates[1]!()
    const resultB = await b
    expect(resultB.ok).toBe(true)
  })
})

describe('agentEngine model profiles', () => {
  it('falls back to the configured fallback model on turn failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-'))
    const configPath = join(dir, 'config.json')
    await writeFile(configPath, JSON.stringify({
      model: 'main-model',
      providers: [
        {
          id: 'p1',
          name: '测试入口',
          apiKey: 'key-1',
          baseURL: 'https://gw.example.com',
          models: ['main-model', 'backup-model'],
          aliases: {},
          fallbackModel: 'backup-model',
        },
      ],
      activeProviderId: 'p1',
    }), 'utf8')

    const engine = await createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath,
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: new MockModelClient([
        { failWith: '400 模型不存在' },
        { text: '兜底成功的回复' },
      ]),
      toolSpecs: [],
      deferredToolSpecs: [],
    })

    const result = await engine.sendMessage('随便问点什么')
    expect(result.ok).toBe(true)
    // 兜底重试结束后恢复主模型
    expect(engine.snapshot().model).toBe('main-model')
  })

  it('saves, activates and removes model profiles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-'))
    const engine = await createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath: join(dir, 'config.json'),
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: new MockModelClient([]),
      toolSpecs: [],
      deferredToolSpecs: [],
    })

    const profile = {
      id: 'mp-test',
      name: '智谱 GLM',
      remark: '主力',
      website: 'https://open.bigmodel.cn',
      apiKey: 'key-1',
      baseURL: 'https://gw.example.com',
      models: ['glm-5.3-flash'],
      aliases: { 快速: 'glm-5.3-flash' },
      fallbackModel: 'glm-5.3-flash',
    }
    await engine.saveModelProfile(profile)
    expect(engine.listModelProfiles().profiles).toHaveLength(1)

    await engine.activateModelProfile('mp-test', 'glm-5.3-flash')
    const snap = engine.snapshot()
    expect(snap.authConfigured).toBe(true)
    expect(snap.model).toBe('glm-5.3-flash')

    await engine.setFallbackModel('glm-5.3-flash')
    expect(engine.listModelProfiles().profiles[0]?.fallbackModel).toBe('glm-5.3-flash')

    await engine.removeModelProfile('mp-test')
    expect(engine.listModelProfiles().profiles).toHaveLength(0)
  })

  it('fetchProviderModels parses /v1/models responses', async () => {
    const { createServer } = await import('node:http')
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [
          { id: 'm1' },
          { id: 'm2' },
        ],
      }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const baseURL = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`

    const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-'))
    const engine = await createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath: join(dir, 'config.json'),
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: new MockModelClient([]),
      toolSpecs: [],
      deferredToolSpecs: [],
    })

    const ids = await engine.fetchProviderModels({ baseURL, apiKey: 'k' })
    expect(ids).toEqual(['m1', 'm2'])
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  it('persists advanced options and applies fullURL / authField to model list requests', async () => {
    const { createServer } = await import('node:http')
    let seenPath = ''
    let seenAuth = ''
    let seenXKey = ''
    const server = createServer((req, res) => {
      seenPath = req.url ?? ''
      seenAuth = String(req.headers.authorization ?? '')
      seenXKey = String(req.headers['x-api-key'] ?? '')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [
          { id: 'm1' },
        ],
      }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const baseURL = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`

    const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-'))
    const configPath = join(dir, 'config.json')
    const engine = await createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath,
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: new MockModelClient([]),
      toolSpecs: [],
      deferredToolSpecs: [],
    })

    await engine.saveModelProfile({
      id: 'adv',
      name: '高级入口',
      apiKey: 'tok-adv',
      baseURL: `${baseURL}/v1/v1/messages`,
      models: ['m1'],
      aliases: {},
      upstreamFormat: 'openai-chat',
      fullURL: true,
      authField: 'API_KEY',
    })
    await engine.activateModelProfile('adv', 'm1')
    const saved = engine.listModelProfiles().profiles[0]
    expect(saved?.upstreamFormat).toBe('openai-chat')
    expect(saved?.fullURL).toBe(true)
    expect(saved?.authField).toBe('API_KEY')
    const raw = JSON.parse(await readFile(configPath, 'utf8'))
    expect(raw.providers[0]).toMatchObject({ upstreamFormat: 'openai-chat', fullURL: true, authField: 'API_KEY' })

    const ids = await engine.fetchProviderModels({
      baseURL: `${baseURL}/v1/v1/messages`,
      apiKey: 'tok-adv',
      fullURL: true,
      authField: 'API_KEY',
    })
    expect(ids).toEqual(['m1'])
    expect(seenPath).toBe('/v1/v1/messages')
    expect(seenAuth).toBe('')
    expect(seenXKey).toBe('tok-adv')
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
})

describe('agentEngine session removal', () => {
  it('deletes a session file and resets in memory without creating an empty session file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-engine-'))
    const engine = await createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath: join(dir, 'config.json'),
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: new MockModelClient([
        { text: '第一轮' },
        { text: '第二轮' },
      ]),
      toolSpecs: [],
      deferredToolSpecs: [],
    })

    await engine.sendMessage('第一问')
    const firstId = engine.snapshot().sessionId

    await engine.removeSession(firstId)
    // 删除当前会话 → 内存里重置出一个新的活动会话
    expect(engine.snapshot().sessionId).not.toBe(firstId)
    expect(engine.snapshot().messageCount).toBe(0)
    // 但磁盘上不得产生新的空会话文件:落盘会让侧栏立刻冒出空会话,
    // 且它又是活动会话,再删又生成一个,表现为"新会话删不掉"
    let sessions = await engine.listSessions()
    expect(sessions.find(s => s.id === firstId)).toBeUndefined()
    expect(sessions).toHaveLength(0)

    // 对已删除的 id 再删一次:安全无副作用,也不产生新文件
    await expect(engine.removeSession(firstId)).resolves.toBeUndefined()
    expect(await engine.listSessions()).toHaveLength(0)

    // 新活动会话真正发出消息后才落盘、进入会话列表
    await engine.sendMessage('第二问')
    const secondId = engine.snapshot().sessionId
    sessions = await engine.listSessions()
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.id).toBe(secondId)
  })

  it('does not resurrect a deleted session when its running turn finishes', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered = false
    const slowTool = defineTool({
      name: 'slow',
      description: '挂起直到测试放行',
      schema: z.object({}),
      requiredPermission: 'workspaceWrite',
      async execute() {
        entered = true
        await gate
        return { output: 'done' }
      },
    })
    const { engine } = await makeEngine(
      [
        { text: '开场' },
        {
          toolUse: { id: 's1', name: 'slow', input: {} },
        },
        { text: '恢复' },
      ],
      [slowTool],
    )

    // 第一回合正常完成,会话已落盘
    await engine.sendMessage('开场')
    const id = engine.snapshot().sessionId
    expect(await engine.listSessions()).toHaveLength(1)

    // 第二回合挂在工具上,删除正在运行的会话
    const sending = engine.sendMessage('慢慢来')
    await vi.waitFor(() => expect(entered).toBe(true))
    await engine.removeSession(id)
    // 删除只是 abort 回合;放行工具让回合收尾走 persistRunner
    release()
    await sending
    // 留一个微任务间隙,确保回合 finally 中的写盘逻辑已执行
    await new Promise(resolve => setTimeout(resolve, 0))

    const sessions = await engine.listSessions()
    // 被删会话没有复活;也不会冒出新的空会话文件
    expect(sessions.find(s => s.id === id)).toBeUndefined()
    expect(sessions).toHaveLength(0)
  })
})

describe('agentEngine commands and permission mode', () => {
  it('executes slash commands and reports unknown ones', async () => {
    const { engine, events } = await makeEngine([])
    const handled = await engine.runCommand('/cost')
    expect(handled.handled).toBe(true)
    expect(events.some(e => e.type === 'notice' && e.text.includes('条消息'))).toBe(true)

    const unknown = await engine.runCommand('/nope')
    expect(unknown.handled).toBe(true)
    expect(events.some(e => e.type === 'notice' && e.text.includes('未知命令'))).toBe(true)

    const plain = await engine.runCommand('普通消息不是命令')
    expect(plain.handled).toBe(false)
  })

  it('/clear resets the session through the command path', async () => {
    const { engine, events } = await makeEngine([
      { text: 'ok' },
    ])
    await engine.sendMessage('q')
    expect(engine.snapshot().messageCount).toBe(2)

    await engine.runCommand('/clear')
    expect(engine.snapshot().messageCount).toBe(0)
    expect(events.some(e => e.type === 'session-changed')).toBe(true)
  })

  it('reads and switches the permission mode', async () => {
    const { engine, events } = await makeEngine([])
    expect(engine.getPermissionMode()).toBe('workspaceWrite')

    engine.setPermissionMode('readonly')
    expect(engine.getPermissionMode()).toBe('readonly')
    expect(events.some(e => e.type === 'notice' && e.text.includes('权限模式已切换'))).toBe(true)
  })
})

describe('agentEngine session title', () => {
  it('generates a title from the first user message and broadcasts it', async () => {
    const { engine, events } = await makeEngine([
      { text: 'ok' },
    ])
    await engine.sendMessage('  帮我重构\n一下 loop 模块,这是第二行  ')

    const title = engine.snapshot().title
    expect(title).toContain('帮我重构')
    expect(title).toContain('这是第二行')
    expect(title!.length).toBeLessThanOrEqual(25)
    expect(events.some(e => e.type === 'session-changed' && e.title === title)).toBe(true)
  })

  it('keeps the existing title on later messages', async () => {
    const { engine } = await makeEngine([
      { text: 'ok' },
    ])
    await engine.sendMessage('第一问')
    const first = engine.snapshot().title
    await engine.sendMessage('第二问完全不同的内容,不应该改变标题')
    expect(engine.snapshot().title).toBe(first)
  })

  it('clears the title on new session so the next message generates a fresh one', async () => {
    const { engine } = await makeEngine([
      { text: 'ok' },
      { text: 'ok' },
    ])
    await engine.sendMessage('第一个会话的标题')
    expect(engine.snapshot().title).toBe('第一个会话的标题')

    await engine.newSession()
    // 新建会话必须清空旧标题,否则会一直显示上一个会话的标题
    expect(engine.snapshot().title).toBeUndefined()

    await engine.sendMessage('第二个会话的新标题')
    expect(engine.snapshot().title).toBe('第二个会话的新标题')
  })
})

describe('agentEngine rewind and fork', () => {
  it('rewinds a single turn: rolls back only that turn\'s changes and keeps the session and other turns', async () => {
    const { engine, events, dir } = await makeEngine(
      [
        {
          toolUses: [
            {
              id: 'w1',
              name: 'write_file',
              input: { path: 'created.txt', content: 'hello' },
            },
            {
              id: 'w2',
              name: 'write_file',
              input: { path: 'existing.txt', content: 'changed-1' },
            },
          ],
        },
        { text: '第一答' },
        {
          toolUse: {
            id: 'w3',
            name: 'write_file',
            input: { path: 'existing.txt', content: 'changed-2' },
          },
        },
        { text: '第二答' },
      ],
      [writeFileTool],
    )
    await writeFile(join(dir, 'existing.txt'), 'original', 'utf8')
    await engine.sendMessage('写文件')
    await engine.sendMessage('再改一次')
    expect(await engine.listFileChanges()).toHaveLength(2)
    const id = engine.snapshot().sessionId
    expect(await readFile(join(dir, 'created.txt'), 'utf8')).toBe('hello')
    expect(await readFile(join(dir, 'existing.txt'), 'utf8')).toBe('changed-2')

    await engine.rewindToTurn(2)

    // 会话保留:仅删除第 2 轮的消息
    expect(engine.snapshot().sessionId).toBe(id)
    expect(engine.snapshot().messageCount).toBe(5)
    expect(engine.listTurns().map(t => t.index)).toEqual([1])
    // 只回滚第 2 轮的修改:existing.txt 回到第 2 轮编辑前(即第 1 轮后)的内容,第 1 轮的修改保留
    expect(await readFile(join(dir, 'created.txt'), 'utf8')).toBe('hello')
    expect(await readFile(join(dir, 'existing.txt'), 'utf8')).toBe('changed-1')
    // 变更记录只剩第 1 轮的操作,会话文件仍在
    const changes = await engine.listFileChanges()
    expect(changes.map(item => basename(item.path)).sort()).toEqual(['created.txt', 'existing.txt'])
    expect(changes.find(item => basename(item.path) === 'existing.txt')).toMatchObject({ before: 'original', after: 'changed-1' })
    expect(JSON.parse(await readFile(join(dir, '..', 'changes', `${id}.ops.json`), 'utf8'))).toHaveLength(2)
    const notice = events.filter(e => e.type === 'notice').at(-1)
    expect(notice && notice.type === 'notice' && notice.text).toContain('已撤销第 2 轮')

    // 再撤销第 1 轮:文件回到会话开始前,会话本身仍保留
    await engine.rewindToTurn(1)
    expect(engine.snapshot().sessionId).toBe(id)
    expect(engine.snapshot().messageCount).toBe(0)
    expect(engine.listTurns()).toEqual([])
    expect(await readFile(join(dir, 'created.txt'), 'utf8').catch(() => null)).toBeNull()
    expect(await readFile(join(dir, 'existing.txt'), 'utf8')).toBe('original')
    expect(await engine.listFileChanges()).toEqual([])
    expect(await readFile(join(dir, `${id}.json`), 'utf8')).toBeTruthy()
    const finalNotice = events.filter(e => e.type === 'notice').at(-1)
    expect(finalNotice && finalNotice.type === 'notice' && finalNotice.text).toContain('已撤销第 1 轮')
  })

  it('rejects out-of-range rewind indices', async () => {
    const { engine } = await makeEngine([])
    await engine.sendMessage('第一问')
    await expect(engine.rewindToTurn(2)).rejects.toThrow('找不到第 2 轮对话')
  })

  it('forks from a turn: keeps that turn onward, compresses the prefix into a summary and switches over', async () => {
    const { engine, events, dir } = await makeEngine([
      { text: '第一答' },
      { text: '第二答' },
      { text: '第三答' },
    ])
    await engine.sendMessage('第一问')
    await engine.sendMessage('第二问')
    await engine.sendMessage('第三问')
    const oldId = engine.snapshot().sessionId

    await engine.forkFromTurn(2)

    const snap = engine.snapshot()
    expect(snap.sessionId).not.toBe(oldId)
    // 摘要 system 消息 + 第 2 轮 2 条 + 第 3 轮 2 条
    expect(snap.messageCount).toBe(5)
    expect(snap.title).toContain('第二问')
    const history = engine.history()
    expect(history[0]?.role).toBe('system')
    const summary = history[0]?.content[0]
    const summaryText = summary?.type === 'text'
      ? summary.text
      : ''
    expect(summaryText).toContain('此前对话摘要')
    expect(summaryText).toContain(`${snap.sessionId}#0001`)
    // 只保留当前轮(第 2 轮)及之后的对话,之前的原文被截断
    expect(history[1]).toMatchObject({
      role: 'user',
      content: [
        { type: 'text', text: '第二问' },
      ],
    })
    expect(history[2]).toMatchObject({
      role: 'assistant',
      content: [
        { type: 'text', text: '第二答' },
      ],
    })
    expect(history[3]).toMatchObject({
      role: 'user',
      content: [
        { type: 'text', text: '第三问' },
      ],
    })
    expect(history[4]).toMatchObject({
      role: 'assistant',
      content: [
        { type: 'text', text: '第三答' },
      ],
    })
    const keptRaw = history.slice(1).map(message => JSON.stringify(message)).join('\n')
    expect(keptRaw).not.toContain('第一问')
    expect(keptRaw).not.toContain('第一答')
    // 之前的原文完整归档在记忆库中,可通过指针回查
    const archived = await readFile(join(dir, '..', 'memory', snap.sessionId, '0001-full.json'), 'utf8')
    expect(archived).toContain('第一问')
    expect(archived).toContain('第一答')
    // 原会话不受影响
    const oldFile = await readFile(join(dir, `${oldId}.json`), 'utf8')
    expect(oldFile).toContain('第三问')
    const changed = events.filter(e => e.type === 'session-changed').at(-1)
    expect(changed && changed.type === 'session-changed' && changed.sessionId).toBe(snap.sessionId)
    const focused = events.filter(e => e.type === 'focus-changed').at(-1)
    expect(focused && focused.type === 'focus-changed' && focused.sessionId).toBe(snap.sessionId)
  })

  it('forking at the first turn has no prefix to compress and keeps all messages', async () => {
    const { engine, dir } = await makeEngine([
      { text: '第一答' },
      { text: '第二答' },
    ])
    await engine.sendMessage('第一问')
    await engine.sendMessage('第二问')
    const oldId = engine.snapshot().sessionId

    await engine.forkFromTurn(1)

    const snap = engine.snapshot()
    expect(snap.sessionId).not.toBe(oldId)
    expect(snap.messageCount).toBe(4)
    expect(engine.history()[0]?.role).toBe('user')
    expect(snap.title).toContain('第一问')
    expect(await readFile(join(dir, '..', 'memory', snap.sessionId, '0001-full.json'), 'utf8').catch(() => null)).toBeNull()
  })

  it('fork trims a dangling user message left by an interrupted turn', async () => {
    const { engine } = await makeEngine([
      { text: '第一答' },
    ])
    await engine.sendMessage('第一问')
    // 模拟中断:直接追加一条没有回复的用户消息(abort 契约下也会出现)
    engine.history().push({
      role: 'user',
      content: [
        { type: 'text', text: '半截输入' },
      ],
    })

    await engine.forkFromTurn(1)

    expect(engine.snapshot().messageCount).toBe(2)
    expect(engine.history().at(-1)?.content[0]).toMatchObject({ text: '第一答' })
  })

  it('rewinding a turn in a fork rolls back only that turn, keeping inherited changes of earlier turns', async () => {
    const { engine, dir } = await makeEngine(
      [
        {
          toolUses: [
            {
              id: 'w1',
              name: 'write_file',
              input: { path: 'created.txt', content: 'one' },
            },
          ],
        },
        { text: '第一答' },
        {
          toolUses: [
            {
              id: 'w2',
              name: 'write_file',
              input: { path: 'created.txt', content: 'two' },
            },
            {
              id: 'w3',
              name: 'write_file',
              input: { path: 'other.txt', content: 'new-file' },
            },
          ],
        },
        { text: '第二答' },
        {
          toolUse: {
            id: 'w4',
            name: 'write_file',
            input: { path: 'created.txt', content: 'three' },
          },
        },
        { text: '第三答' },
      ],
      [writeFileTool],
    )
    await engine.sendMessage('第一问')
    await engine.sendMessage('第二问')
    const sourceId = engine.snapshot().sessionId

    // 从第 2 轮签出分支:窗口内包含第 2 轮对 created.txt 的修改与 other.txt 的新建
    await engine.forkFromTurn(2)
    const forkId = engine.snapshot().sessionId
    expect(forkId).not.toBe(sourceId)
    const inherited = await engine.listFileChanges()
    const pathOf = (item: { path: string }): string => basename(item.path)
    expect(inherited.map(pathOf).sort()).toEqual(['created.txt', 'other.txt'])
    expect(inherited.find(item => pathOf(item) === 'created.txt')).toMatchObject({
      toolUseId: 'w2',
      before: 'one',
      after: 'two',
      status: 'modified',
    })
    expect(inherited.find(item => pathOf(item) === 'other.txt')).toMatchObject({
      toolUseId: 'w3',
      before: '',
      after: 'new-file',
      status: 'created',
    })

    // 分支内继续修改 created.txt
    await engine.sendMessage('第三问')
    expect(await engine.listFileChanges()).toHaveLength(2)

    // 只撤销 fork 里的第 2 轮(第三问):created.txt 回到第三问之前的内容 'two'
    await engine.rewindToTurn(2)

    expect(engine.snapshot().sessionId).toBe(forkId)
    expect(engine.snapshot().messageCount).toBe(6)
    expect(await readFile(join(dir, 'created.txt'), 'utf8')).toBe('two')
    expect(await readFile(join(dir, 'other.txt'), 'utf8')).toBe('new-file')
    // 第 1 轮(继承自源会话)的变更记录保留
    const changes = await engine.listFileChanges()
    expect(changes.map(pathOf).sort()).toEqual(['created.txt', 'other.txt'])
    expect(changes.find(item => pathOf(item) === 'created.txt')).toMatchObject({
      before: 'one',
      after: 'two',
    })
    // 源会话不受影响
    const sessions = await engine.listSessions()
    expect(sessions.some(item => item.id === sourceId)).toBe(true)
    const sourceChanges = await engine.listFileChanges(sourceId)
    expect(sourceChanges.map(pathOf).sort()).toEqual(['created.txt', 'other.txt'])
    expect(sourceChanges.find(item => pathOf(item) === 'created.txt')).toMatchObject({
      before: '',
      status: 'created',
    })
  })

  it('restart restores the latest session with content, keeping its change records', async () => {
    const writer = defineTool({
      name: 'writer',
      description: 'fake writer with change meta',
      schema: z.object({
        path: z.string(),
      }),
      requiredPermission: 'workspaceWrite',
      async execute(input) {
        return {
          output: 'ok',
          meta: {
            change: {
              path: input.path,
              before: 'old\n',
              after: 'new\n',
              status: 'modified',
            },
          },
        }
      },
    })
    const { engine, dir } = await makeEngine(
      [
        {
          toolUse: {
            id: 't1',
            name: 'writer',
            input: { path: 'a.txt' },
          },
        },
        { text: 'done' },
      ],
      [writer],
    )

    await engine.sendMessage('写文件')
    // 排空变更写入链,确保记录已落盘
    expect(await engine.listFileChanges()).toHaveLength(1)
    const firstId = engine.snapshot().sessionId

    // 模拟重启:同一数据目录新建引擎,应恢复最近有内容的会话并接上变更记录
    const reopened = await createAgentEngine({
      cwd: dir,
      sessionsDir: dir,
      configPath: join(dir, 'config.json'),
      credentialsPath: join(dir, 'credentials.json'),
      modelClient: new MockModelClient([
        { text: '继续' },
      ]),
      toolSpecs: [writer],
      deferredToolSpecs: [],
    })
    expect(reopened.snapshot().sessionId).toBe(firstId)
    const records = await reopened.listFileChanges()
    expect(records).toHaveLength(1)
    expect(records[0]?.path).toBe('a.txt')
    expect(records[0]?.sessionId).toBe(firstId)
  })
})

describe('agentEngine group session storage', () => {
  it('migrates existing sessions into the group dir, keeps new sessions in the default dir', async () => {
    const sessionsDir = await mkdtemp(join(tmpdir(), 'sigma-engine-sessions-'))
    const group = await mkdtemp(join(tmpdir(), 'sigma-engine-group-'))
    const configPath = join(sessionsDir, 'config.json')
    const old = createSession(group)
    old.messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '旧会话内容' },
        ],
      },
    ]
    await saveSession(old, sessionsDir)

    const engine = await createAgentEngine({
      cwd: group,
      sessionsDir,
      configPath,
      credentialsPath: join(sessionsDir, 'credentials.json'),
      modelClient: new MockModelClient([]),
      toolSpecs: [],
      deferredToolSpecs: [],
    })

    // 已有会话迁到组目录,默认目录不再有它的文件
    const localFile = groupSessionFile(group, old.id)
    expect(await readFile(localFile, 'utf8')).toContain('旧会话内容')
    expect(await readFile(join(sessionsDir, `${old.id}.json`), 'utf8').catch(() => null)).toBeNull()
    const config = JSON.parse(await readFile(configPath, 'utf8')) as { sessionGroups?: string[] }
    expect(config.sessionGroups).toContain(group)

    // 查询/恢复/搜索都覆盖组目录
    const listed = await engine.listSessions()
    expect(listed.find(s => s.id === old.id)?.file).toBe(localFile)
    expect((await engine.history(old.id))[0]?.content[0]).toMatchObject({ text: '旧会话内容' })
    expect((await engine.searchSessions('旧会话内容'))[0]?.sessionId).toBe(old.id)
    await engine.resumeSession(old.id)
    expect(engine.snapshot().sessionId).toBe(old.id)

    // 新建会话落回默认目录
    await engine.newSession()
    const freshId = engine.snapshot().sessionId
    expect(await readFile(join(sessionsDir, `${freshId}.json`), 'utf8').catch(() => null)).not.toBeNull()
    expect(await readFile(groupSessionFile(group, freshId), 'utf8').catch(() => null)).toBeNull()

    // 删除组目录会话时连同 .sigma/<sessionId>/ 一起清掉
    await engine.removeSession(old.id)
    expect(await readFile(localFile, 'utf8').catch(() => null)).toBeNull()
    expect((await engine.listSessions()).some(s => s.id === old.id)).toBe(false)
  })

  it('moves a group session file when its working directory changes', async () => {
    const sessionsDir = await mkdtemp(join(tmpdir(), 'sigma-engine-sessions-'))
    const groupA = await mkdtemp(join(tmpdir(), 'sigma-engine-group-'))
    const groupB = await mkdtemp(join(tmpdir(), 'sigma-engine-group-'))
    const old = createSession(groupA)
    old.messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '跟随分组搬家' },
        ],
      },
    ]
    await saveSession(old, sessionsDir)

    const engine = await createAgentEngine({
      cwd: groupA,
      sessionsDir,
      configPath: join(sessionsDir, 'config.json'),
      credentialsPath: join(sessionsDir, 'credentials.json'),
      modelClient: new MockModelClient([]),
      toolSpecs: [],
      deferredToolSpecs: [],
    })
    expect(engine.snapshot().sessionId).toBe(old.id)

    await engine.setWorkingDirectory(groupB)
    expect(await readFile(groupSessionFile(groupB, old.id), 'utf8')).toContain('跟随分组搬家')
    expect(await readFile(groupSessionFile(groupA, old.id), 'utf8').catch(() => null)).toBeNull()
    expect((await engine.listSessions()).find(s => s.id === old.id)?.cwd).toBe(groupB)
  })
})

describe('agentEngine session attachments', () => {
  async function sessionInGroup(dirName: string) {
    const sessionsDir = await mkdtemp(join(tmpdir(), `${dirName}-sessions-`))
    const group = await mkdtemp(join(tmpdir(), `${dirName}-group-`))
    const session = createSession(group)
    session.messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '旧会话内容' },
        ],
      },
    ]
    await saveSession(session, sessionsDir)
    const engine = await createAgentEngine({
      cwd: group,
      sessionsDir,
      configPath: join(sessionsDir, 'config.json'),
      credentialsPath: join(sessionsDir, 'credentials.json'),
      modelClient: new MockModelClient([]),
      toolSpecs: [],
      deferredToolSpecs: [],
    })
    return { engine, sessionsDir, group, session }
  }

  it('saves pasted files next to the session record and removes the cache with the session', async () => {
    const { engine, sessionsDir, group, session } = await sessionInGroup('sigma-attach')
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
    const image = await engine.saveAttachment({ name: '截图.png', mimeType: 'image/png', data: png })
    expect(image.path.startsWith(join(group, '.sigma', session.id, 'attachments'))).toBe(true)
    expect(image.isImage).toBe(true)
    expect(image.binary).toBe(true)
    expect(image.preview).toContain('data:image/png;base64,')
    expect(await stat(image.path).catch(() => null)).not.toBeNull()

    const text = await engine.saveAttachment({
      name: 'note.md',
      mimeType: 'text/markdown',
      data: Buffer.from('# 标题').toString('base64'),
    })
    expect(text.binary).toBe(false)
    expect(text.content).toBe('# 标题')

    await expect(engine.removeAttachment(join(sessionsDir, 'not-an-attachment.txt'))).rejects.toThrow(/不是会话附件缓存/)
    await engine.removeAttachment(text.path)
    expect(await stat(text.path).catch(() => null)).toBeNull()

    await engine.removeSession(session.id)
    expect(await stat(image.path).catch(() => null)).toBeNull()
    expect((await engine.listSessions()).some(s => s.id === session.id)).toBe(false)
  })

  it('moves the attachment cache when the working directory changes', async () => {
    const { engine, group, session } = await sessionInGroup('sigma-attach-move')
    const groupB = await mkdtemp(join(tmpdir(), 'sigma-attach-move-group-'))
    const saved = await engine.saveAttachment({
      name: 'a.txt',
      mimeType: 'text/plain',
      data: Buffer.from('内容').toString('base64'),
    })
    expect(saved.path).toContain(join(group, '.sigma', session.id, 'attachments'))

    await engine.setWorkingDirectory(groupB)
    expect(await stat(saved.path).catch(() => null)).toBeNull()
    expect(await readFile(join(groupB, '.sigma', session.id, 'attachments', basename(saved.path)), 'utf8')).toBe('内容')
  })

  it('per-turn rewind keeps the session file and its attachment cache', async () => {
    const sessionsDir = await mkdtemp(join(tmpdir(), 'sigma-attach-default-'))
    const engine = await createAgentEngine({
      cwd: sessionsDir,
      sessionsDir,
      configPath: join(sessionsDir, 'config.json'),
      credentialsPath: join(sessionsDir, 'credentials.json'),
      modelClient: new MockModelClient([
        { text: 'ok' },
      ]),
      toolSpecs: [],
      deferredToolSpecs: [],
    })
    // 先跑一轮,让会话文件与轮次都落盘
    await engine.sendMessage('你好')
    const id = engine.snapshot().sessionId
    const saved = await engine.saveAttachment({
      name: 'p.png',
      mimeType: 'image/png',
      data: Buffer.from('89504e47', 'hex').toString('base64'),
    })
    expect(saved.path).toContain(join(sessionsDir, id, 'attachments'))
    expect(await stat(saved.path).catch(() => null)).not.toBeNull()

    // 按轮撤销:会话与其附件缓存都保留,附件随会话存活、删会话时才清理
    await engine.rewindToTurn(1)
    expect(engine.snapshot().sessionId).toBe(id)
    expect(engine.snapshot().messageCount).toBe(0)
    expect(await readFile(join(sessionsDir, `${id}.json`), 'utf8')).toBeTruthy()
    expect(await stat(saved.path).catch(() => null)).not.toBeNull()
  })
})

describe('agentEngine provider-aware model switching', () => {
  it('activates the owning provider when switching to one of its models', async () => {
    const { engine, dir, events } = await makeEngine([])
    await engine.saveModelProfile({
      id: 'gw-a',
      name: '网关A',
      apiKey: 'tok-a',
      baseURL: 'https://a.example.com/api/anthropic',
      models: ['model-a'],
      aliases: {},
    })
    await engine.saveModelProfile({
      id: 'gw-b',
      name: '网关B',
      apiKey: 'tok-b',
      baseURL: 'https://b.example.com/api/anthropic',
      models: ['model-b'],
      aliases: { 'model-b': '模型B别名' },
    })

    await engine.switchModel('model-a')
    expect(engine.listModelProfiles().activeProfileId).toBe('gw-a')
    expect(engine.snapshot().model).toBe('model-a')

    await engine.switchModel('model-b')
    expect(engine.listModelProfiles().activeProfileId).toBe('gw-b')
    expect(engine.snapshot().model).toBe('model-b')
    expect(events.some(e => e.type === 'notice' && e.text.includes('入口「网关B」'))).toBe(true)

    const config = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'))
    expect(config.activeProviderId).toBe('gw-b')
    expect(config.model).toBe('model-b')
    expect(config.models).toContain('model-a')
    expect(config.models).toContain('model-b')

    // 不属于任何入口的自由模型仍走原来的纯模型切换路径
    await engine.switchModel('free-model')
    expect(engine.listModelProfiles().activeProfileId).toBe('gw-b')
    expect(engine.snapshot().model).toBe('free-model')
  })

  it('emits a choice request and feeds the user decision back to the model', async () => {
    const { engine, events, waitFor } = await makeEngine([
      {
        toolUse: {
          id: 'c1',
          name: 'ask_user',
          input: {
            question: '选哪个方案?',
            options: [
              { id: 'a', label: '方案 A' },
              { id: 'b', label: '方案 B', recommended: true },
            ],
          },
        },
      },
      { text: '按你选的继续' },
    ])

    const sending = engine.sendMessage('有两种方案')
    const picked = await waitFor(event => event.type === 'choice-request')
    if (picked.type !== 'choice-request')
      throw new Error('unreachable')
    expect(picked.request.options[0]).toMatchObject({ id: 'b', recommended: true })

    engine.resolveChoice(picked.requestId, { kind: 'option', optionId: 'b' })
    const result = await sending

    expect(result.ok).toBe(true)
    const toolResultEvent = events.find((event) => {
      return event.type === 'agent-event'
        && event.event.type === 'tool_result'
        && event.event.toolUseId === 'c1'
    })
    if (!toolResultEvent || toolResultEvent.type !== 'agent-event' || toolResultEvent.event.type !== 'tool_result')
      throw new Error('unreachable')
    expect(toolResultEvent.event.isError).toBe(false)
    expect(JSON.parse(toolResultEvent.event.preview ?? '{}')).toMatchObject({
      status: 'chosen',
      optionId: 'b',
    })
  })
})
