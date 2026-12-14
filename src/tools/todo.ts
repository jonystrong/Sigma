import { readFile } from 'node:fs/promises'
// @env node
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { writeAtomic } from './fs-utils'
import { defineTool } from './registry'

export interface TodoItem { id: number, text: string, done: boolean, createdAt: string }

function todoDir(ctx: { env: Record<string, string> }): string {
  return ctx.env.SIGMA_DIR ?? join(homedir(), '.sigma')
}

function todoPath(ctx: { env: Record<string, string> }): string {
  return join(todoDir(ctx), 'todos.json')
}

async function readTodos(ctx: { env: Record<string, string> }): Promise<{ items: TodoItem[], warning?: string }> {
  const raw = await readFile(todoPath(ctx), 'utf8').catch(() => null)
  if (raw == null)
    return { items: [] }
  try {
    const parsed = JSON.parse(raw) as TodoItem[]
    return {
      items: Array.isArray(parsed)
        ? parsed
        : [],
    }
  }
  catch {
    // fail-honest:损坏时按空处理,但必须说出来
    return { items: [], warning: 'todos.json 损坏,已按空列表处理(下次写入会覆盖)' }
  }
}

export const todoListTool = defineTool({
  name: 'todo_list',
  description: [
    'Read the user\'s persistent todo list (stored at ~/.sigma/todos.json).',
    'Use: checking pending tasks before planning work.',
    'Output: JSON {items: [{id, text, done, createdAt}], warning?}.',
  ].join(' '),
  schema: z.object({}),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(_input, ctx) {
    const { items, warning } = await readTodos(ctx)
    return {
      output: JSON.stringify({
        items,
        ...(warning
          ? { warning }
          : {}),
      }),
      meta: { count: items.length },
    }
  },
})

export const todoWriteTool = defineTool({
  name: 'todo_write',
  description: [
    'Mutate the user\'s persistent todo list: add / done / remove.',
    'Use: recording tasks the user asked to track or that span multiple turns.',
    'add requires text; done/remove require id.',
    'Output: JSON {ok, items} with the full list after the change.',
  ].join(' '),
  schema: z.object({
    action: z.enum(['add', 'done', 'remove']),
    text: z.string().optional().describe('Task text (action=add)'),
    id: z.number().int().optional().describe('Task id (action=done|remove)'),
  }),
  requiredPermission: 'workspaceWrite',
  sensitivity: 'sensitive',
  async execute(input, ctx) {
    const { items, warning } = await readTodos(ctx)
    if (warning && items.length === 0 && input.action !== 'add') {
      return {
        output: JSON.stringify({ error: 'store_corrupted', detail: warning }),
        isError: true,
      }
    }

    if (input.action === 'add') {
      if (!input.text?.trim()) {
        return {
          output: JSON.stringify({ error: 'missing_text' }),
          isError: true,
        }
      }
      const nextId = items.reduce((max, item) => Math.max(max, item.id), 0) + 1
      items.push({
        id: nextId,
        text: input.text.trim(),
        done: false,
        createdAt: new Date().toISOString(),
      })
    }
    else if (input.action === 'done') {
      const item = items.find(t => t.id === input.id)
      if (!item) {
        return {
          output: JSON.stringify({ error: 'not_found', id: input.id }),
          isError: true,
        }
      }
      item.done = true
    }
    else {
      const index = items.findIndex(t => t.id === input.id)
      if (index < 0) {
        return {
          output: JSON.stringify({ error: 'not_found', id: input.id }),
          isError: true,
        }
      }
      items.splice(index, 1)
    }

    await writeAtomic(todoPath(ctx), JSON.stringify(items, null, 2))
    return {
      output: JSON.stringify({ ok: true, items }),
      meta: { count: items.length },
    }
  },
})
