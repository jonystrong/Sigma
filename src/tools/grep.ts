// @env node
import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { truncateWithNote } from './fs-utils'
import { defineTool } from './registry'

const MAX_RESULTS = 100
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist'])
const BINARY_SNIFF_BYTES = 8000

interface Match { file: string, line: number, text: string }

function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i')
}

async function* walk(dir: string): AsyncGenerator<string> {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name))
        yield* walk(full)
    }
    else if (entry.isFile()) {
      yield full
    }
  }
}

async function collectFiles(root: string, isFile: boolean, include: RegExp | null): Promise<string[]> {
  const files: string[] = []
  if (isFile) {
    files.push(root)
    return files
  }
  for await (const file of walk(root)) {
    if (include && !include.test(file.split(/[\\/]/).pop() ?? ''))
      continue
    files.push(file)
  }
  return files
}

async function searchFile(file: string, regex: RegExp, remaining: number): Promise<Match[]> {
  const buffer = await readFile(file).catch(() => null)
  if (!buffer || buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0))
    return []

  const matches: Match[] = []
  const lines = buffer.toString('utf8').split('\n')
  for (let i = 0; i < lines.length && matches.length < remaining; i++) {
    const line = lines[i] ?? ''
    if (regex.test(line)) {
      matches.push({
        file,
        line: i + 1,
        text: line.trim().slice(0, 200),
      })
    }
  }
  return matches
}

export const grepTool = defineTool({
  name: 'grep',
  description: [
    'Search file contents with a JS regular expression; returns "file:line: text" matches.',
    'Use: finding code by content. Do NOT use for listing files by name (use glob).',
    'Searches the given path recursively (default: cwd), skipping node_modules/.git/dist and binary files.',
    'Output: JSON {count, truncated, lines}; capped at 100 matches.',
  ].join(' '),
  schema: z.object({
    pattern: z.string().min(1).describe('JavaScript regular expression'),
    path: z.string().optional().describe('File or directory to search, absolute or relative to cwd (default: cwd)'),
    include: z.string().optional().describe('Filename filter with * wildcards, e.g. "*.ts"'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(input, ctx) {
    let regex: RegExp
    try {
      regex = new RegExp(input.pattern)
    }
    catch (err) {
      return {
        output: JSON.stringify({
          error: 'invalid_regex',
          reason: err instanceof Error
            ? err.message
            : String(err),
        }),
        isError: true,
      }
    }

    const root = input.path
      ? (isAbsolute(input.path)
          ? input.path
          : resolve(ctx.cwd, input.path))
      : ctx.cwd
    const info = await stat(root).catch(() => null)
    if (!info) {
      return {
        output: JSON.stringify({ error: 'not_found', path: root }),
        isError: true,
      }
    }

    const include = input.include
      ? wildcardToRegExp(input.include)
      : null
    const files = await collectFiles(root, info.isFile(), include)

    const matches: Match[] = []
    for (const file of files) {
      const found = await searchFile(file, regex, MAX_RESULTS - matches.length)
      matches.push(...found)
      if (matches.length >= MAX_RESULTS)
        break
    }

    const rendered = matches.map(m => `${m.file}:${m.line}: ${m.text}`).join('\n')
    const { text, truncated } = truncateWithNote(rendered)
    return {
      output: JSON.stringify({
        count: matches.length,
        truncated: truncated || matches.length >= MAX_RESULTS,
        lines: matches.length === 0
          ? []
          : text,
      }),
      meta: { count: matches.length },
    }
  },
})
