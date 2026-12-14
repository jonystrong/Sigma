// @env node
import type { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { z } from 'zod'
import { killTree } from './process-utils'
import { defineTool } from './registry'

const DEFAULT_TIMEOUT_MS = 5000
const MAX_TIMEOUT_MS = 10000
const MAX_OUTPUT_CHARS = 30000

export const nodeReplTool = defineTool({
  name: 'node_repl',
  description: [
    'Evaluate a JavaScript (ESM) snippet in a fresh Node process and get JSON {stdout, stderr, exitCode}.',
    'Use: quick math, data transforms, library behavior checks. Nothing persists between calls.',
    'Print results with console.log; the value of the last expression is NOT returned automatically.',
    'This executes arbitrary code: gated behind dangerFullAccess. Timeout kills the process tree (default 5s, cap 10s).',
  ].join(' '),
  schema: z.object({
    code: z.string().min(1).describe('JavaScript source to run (ESM)'),
    timeoutMs: z.number().int().positive().max(MAX_TIMEOUT_MS).optional(),
  }),
  requiredPermission: 'dangerFullAccess',
  sensitivity: 'sensitive',
  async execute(input, ctx) {
    const timeoutMs = Math.min(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const child = spawn(process.execPath, ['--input-type=module', '-e', input.code], {
      cwd: ctx.cwd,
      env: {
        ...process.env,
        ...ctx.env,
      },
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })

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
      child.on('error', err => reject(new Error(`failed to start node: ${err.message}`)))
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
    if (stdout.length > MAX_OUTPUT_CHARS)
      stdout = `${stdout.slice(0, MAX_OUTPUT_CHARS)}\n[已截断]`
    if (stderr.length > MAX_OUTPUT_CHARS)
      stderr = `${stderr.slice(0, MAX_OUTPUT_CHARS)}\n[已截断]`

    const exitCode = child.exitCode ?? (interrupted
      ? -1
      : 0)
    return {
      output: JSON.stringify({
        stdout,
        stderr,
        exitCode,
        ...(interrupted
          ? {
              interrupted: true,
              reason: timedOut ? 'timeout' : 'aborted',
            }
          : {}),
      }),
      isError: exitCode !== 0 || interrupted,
      meta: { exitCode, interrupted },
    }
  },
})
