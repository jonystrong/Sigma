import type { PermissionMode } from '../permissions/types'
import type { ToolContext, ToolResult, ToolSpec } from './types'
import { z } from 'zod'

/** 类型推导辅助:schema 类型参数化,execute 的 input 随之联动 */
export function defineTool<S extends z.ZodType>(spec: ToolSpec<S>): ToolSpec<S> {
  return spec
}

export interface ToolDefinition {
  name: string
  description: string
  inputSchema: object
}

/**
 * 工具注册表。zod schema 是单一来源:definitions() 推导 JSON Schema 给 API,
 * execute() 用同一 schema 做运行时校验。
 */
export class ToolRegistry {
  private specs = new Map<string, ToolSpec>()

  register<S extends z.ZodType>(spec: ToolSpec<S>): void {
    if (this.specs.has(spec.name))
      throw new Error(`tool "${spec.name}" is already registered`)
    this.specs.set(spec.name, spec as ToolSpec)
  }

  get(name: string): ToolSpec | undefined {
    return this.specs.get(name)
  }

  names(): string[] {
    return [
      ...this.specs.keys(),
    ]
  }

  /** 未注册工具一律按最高档处理(保守默认) */
  requiredFor(name: string): PermissionMode {
    return this.specs.get(name)?.requiredPermission ?? 'dangerFullAccess'
  }

  definitions(allowed?: Set<string>): ToolDefinition[] {
    const defs: ToolDefinition[] = []
    for (const spec of this.specs.values()) {
      if (allowed && !allowed.has(spec.name))
        continue
      defs.push({
        name: spec.name,
        description: spec.description,
        inputSchema: z.toJSONSchema(spec.schema),
      })
    }
    return defs
  }

  /** JSON.parse + schema 校验 + 白名单检查;一切失败都返回结构化 isError 结果,不 throw */
  async execute(name: string, rawInput: string, ctx: ToolContext): Promise<ToolResult> {
    const spec = this.specs.get(name)
    if (!spec)
      return errorResult(`unknown tool "${name}"`)

    let json: unknown
    try {
      json = JSON.parse(rawInput)
    }
    catch (err) {
      return errorResult(`invalid JSON input for "${name}": ${err instanceof Error
        ? err.message
        : String(err)}`)
    }

    const parsed = spec.schema.safeParse(json)
    if (!parsed.success)
      return errorResult(`invalid input for "${name}": ${parsed.error.message}`)

    try {
      return await spec.execute(parsed.data, ctx)
    }
    catch (err) {
      return errorResult(`tool "${name}" crashed: ${err instanceof Error
        ? err.message
        : String(err)}`)
    }
  }
}

function errorResult(output: string): ToolResult {
  return { output, isError: true }
}
