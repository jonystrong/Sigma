// @env node
import { z } from 'zod'
import { describeLocate, locateTarget } from '../pipeline/locate'
import { defineTool } from './registry'

/**
 * 定位用户提到的文件。四级 fallback 由宿主实现,模型别再自己 left/right 拼路径。
 * 找不到也算结论:把候选与分数返回,让模型据此挂起或换个说法。
 */
export const locatePathTool = defineTool({
  name: 'locate_path',
  description: [
    'Locate a file the user mentioned, with a fixed 4-level fallback: given path -> top-level similar dir -> whole tree + memory hits -> suspended.',
    'Use: BEFORE guessing a path by yourself, especially when the user says "那个文件/上次那个/xxx模块".',
    'Output: JSON {found, path?, level, candidates:[{path, score, why}]}.',
    'found=false means: do not invent a path. Suspend this input and keep going, or ask the user.',
  ].join(' '),
  schema: z.object({
    target: z.string().min(1).describe('用户提到的路径或文件名,原样传进来即可'),
    memoryHits: z.array(z.string()).optional().describe('memory_search 里提到过的候选路径'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(input, ctx) {
    const result = await locateTarget(input.target, {
      cwd: ctx.cwd,
      ...(input.memoryHits
        ? { memoryHits: input.memoryHits }
        : {}),
    })
    // 命中且计划里有等这个输入的挂起步骤:顺手把它接回队列,不用模型自己记着
    const hitScore = result.candidates.find(item => item.path === result.path)?.score ?? 1
    const resolvedStepId = result.found && result.path
      ? ctx.plan?.resolveSuspended?.(input.target, { path: result.path, score: hitScore }) ?? null
      : null
    return {
      output: JSON.stringify({
        ...result,
        summary: describeLocate(result),
        ...(resolvedStepId
          ? { resolvedStepId }
          : {}),
      }),
      meta: { level: result.level, found: result.found },
    }
  },
})
