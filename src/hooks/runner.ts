// @env node
import type { Buffer } from 'node:buffer'
import type { ToolResult } from '../tools/types'
import type { HookRunner, PostToolUseDecision, PreToolUseDecision } from './types'
import { spawn } from 'node:child_process'
import process from 'node:process'

export interface FunctionHook {
  match?: (tool: string) => boolean
  run: (tool: string, input: unknown) => Promise<PreToolUseDecision>
}

export interface FunctionPostHook {
  match?: (tool: string) => boolean
  run: (tool: string, input: unknown, result: ToolResult) => Promise<PostToolUseDecision>
}

/** TS 函数注册档:测试与进程内扩展用 */
export class FunctionHookRunner implements HookRunner {
  constructor(
    private readonly pre: FunctionHook[] = [],
    private readonly post: FunctionPostHook[] = [],
  ) {}

  async runPre(tool: string, input: unknown): Promise<PreToolUseDecision> {
    for (const hook of this.pre) {
      if (hook.match && !hook.match(tool))
        continue
      const decision = await hook.run(tool, input)
      if (decision.action === 'deny')
        return decision
    }
    return { action: 'allow' }
  }

  async runPost(tool: string, input: unknown, result: ToolResult): Promise<PostToolUseDecision> {
    let current: PostToolUseDecision = { action: 'keep' }
    for (const hook of this.post) {
      if (hook.match && !hook.match(tool))
        continue
      const decision = await hook.run(tool, input, result)
      if (decision.action !== 'keep')
        current = decision
    }
    return current
  }
}

export interface ShellHookConfig {
  event: 'pre' | 'post'
  command: string
  /** 不填 = 匹配所有工具 */
  tools?: string[]
}

interface ShellOutcome { code: number | null, stderr: string }

const HOOK_TIMEOUT_MS = 10000

/**
 * 外部 shell 命令档(对齐 claude-code 退出码协议):
 * stdin 传 JSON payload {tool, input};退出码 0=放行 / 2=拒绝(Pre)/ 标记错误(Post)/ 其他=警告放行。
 */
export class ShellHookRunner implements HookRunner {
  constructor(private readonly configs: ShellHookConfig[]) {}

  private matches(config: ShellHookConfig, tool: string): boolean {
    return config.event !== undefined && (!config.tools || config.tools.includes(tool))
  }

  private async runShell(command: string, payload: unknown): Promise<ShellOutcome> {
    const child = spawn(process.env.SIGMA_SHELL || 'bash', ['-c', command], {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
      timeout: HOOK_TIMEOUT_MS,
    })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    return new Promise<ShellOutcome>((resolve) => {
      child.on('error', () => resolve({ code: null, stderr: `hook 启动失败: ${command}` }))
      child.on('close', (code) => {
        resolve({
          code,
          stderr: stderr.trim(),
        })
      })
      child.stdin?.end(JSON.stringify(payload))
    })
  }

  async runPre(tool: string, input: unknown): Promise<PreToolUseDecision> {
    for (const config of this.configs) {
      if (config.event !== 'pre' || !this.matches(config, tool))
        continue
      const { code, stderr } = await this.runShell(config.command, { event: 'pre', tool, input })
      if (code === 2)
        return { action: 'deny', reason: stderr || `hook 拒绝(exit 2): ${config.command}` }
      // 0=放行;其他退出码按协议只是警告,放行
    }
    return { action: 'allow' }
  }

  async runPost(tool: string, input: unknown, result: ToolResult): Promise<PostToolUseDecision> {
    let decision: PostToolUseDecision = { action: 'keep' }
    for (const config of this.configs) {
      if (config.event !== 'post' || !this.matches(config, tool))
        continue
      const { code, stderr } = await this.runShell(config.command, {
        event: 'post',
        tool,
        input,
        result: result.output,
      })
      if (code === 2)
        decision = { action: 'markError', reason: stderr || `post-hook 标记错误(exit 2): ${config.command}` }
    }
    return decision
  }
}
