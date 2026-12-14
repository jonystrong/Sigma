// @env node
import type { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { z } from 'zod'
import { killTree } from './process-utils'
import { defineTool } from './registry'

const DEFAULT_TIMEOUT_MS = 120000
const MAX_TIMEOUT_MS = 600000
const MAX_OUTPUT_CHARS = 30000

export const bashTool = defineTool({
  name: 'bash',
  description: [
    'Run a shell command via "bash -c" and return JSON {stdout, stderr, exitCode}.',
    'Use: git, builds, package managers, directory listing, anything the dedicated tools cannot do.',
    'Each call is independent: no cd/export state persists between calls, so put everything needed into one command.',
    'Non-zero exit codes and timeouts (default 120s, cap 600s) come back as errors with the captured output.',
    'Shell is "bash" from PATH; override with the SIGMA_SHELL environment variable.',
  ].join(' '),
  schema: z.object({
    command: z.string().min(1).describe('Shell command to execute'),
    timeoutMs: z.number().int().positive().max(MAX_TIMEOUT_MS).optional().describe('Kill the process after this many ms'),
  }),
  requiredPermission: 'dangerFullAccess',
  sensitivity: 'sensitive',
  async execute(input, ctx) {
    const shell = process.env.SIGMA_SHELL || 'bash'
    const timeoutMs = Math.min(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)

    const child = spawn(shell, ['-c', input.command], {
      cwd: ctx.cwd,
      env: {
        ...process.env,
        ...ctx.env,
      },
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    // 只杀 shell 本身时,孙进程(如 sleep)仍握着 stdio 管道,close 事件要等它们退出;
    // 必须整树终止(见 process-utils)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, timeoutMs)
    const killOnAbort = (): void => {
      killTree(child)
    }
    ctx.signal?.addEventListener('abort', killOnAbort, { once: true })

    const closed = new Promise<void>((resolve, reject) => {
      child.on('error', (err) => {
        reject(new Error(`failed to start shell "${shell}": ${err.message} (set SIGMA_SHELL to override)`))
      })
      child.on('close', () => resolve())
    })

    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    try {
      await closed
    }
    finally {
      clearTimeout(timer)
      ctx.signal?.removeEventListener('abort', killOnAbort)
    }

    const aborted = ctx.signal?.aborted ?? false
    const interrupted = timedOut || aborted
    const stdoutWasTruncated = stdout.length > MAX_OUTPUT_CHARS
    const stderrWasTruncated = stderr.length > MAX_OUTPUT_CHARS
    if (stdoutWasTruncated)
      stdout = `${stdout.slice(0, MAX_OUTPUT_CHARS)}\n[已截断]`
    if (stderrWasTruncated)
      stderr = `${stderr.slice(0, MAX_OUTPUT_CHARS)}\n[已截断]`

    const exitCode = child.exitCode ?? (interrupted
      ? -1
      : 0)
    return {
      output: JSON.stringify({
        stdout,
        stderr,
        exitCode,
        ...(stdoutWasTruncated || stderrWasTruncated
          ? { truncated: true }
          : {}),
        ...(interrupted
          ? {
              interrupted: true,
              reason: timedOut ? 'timeout' : 'aborted',
            }
          : {}),
      }),
      isError: (exitCode !== 0) || interrupted,
      meta: { exitCode, interrupted, timedOut },
    }
  },
})
