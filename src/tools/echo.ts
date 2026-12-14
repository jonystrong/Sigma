import { z } from 'zod'
import { defineTool } from './registry'

/** M0 的 fake 工具:验证 loop → registry → tool 的完整通路 */
export const echoTool = defineTool({
  name: 'echo',
  description: [
    'Echo the given message back verbatim.',
    'Use: verifying the tool pipeline works, or as a no-op probe.',
    'Do NOT use for real work; this tool performs no action.',
    'Output: the exact message string.',
  ].join(' '),
  schema: z.object({
    message: z.string().min(1).describe('Text to echo back'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(input) {
    return { output: input.message }
  },
})
