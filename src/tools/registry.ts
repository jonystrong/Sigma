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

export interface RegisterOptions { deferred?: boolean }

/**
 * 工具注册表。zod schema 是单一来源:definitions() 推导 JSON Schema 给 API,
 * execute() 用同一 schema 做运行时校验。
 * 延迟加载:deferred 工具不进 definitions(),由 tool_search 检索后载入。
 */
export class ToolRegistry {
  private specs = new Map<string, ToolSpec>()
  private deferred = new Set<string>()

  register<S extends z.ZodType>(spec: ToolSpec<S>, options?: RegisterOptions): void {
    if (this.specs.has(spec.name))
      throw new Error(`tool "${spec.name}" is already registered`)
    this.specs.set(spec.name, spec as ToolSpec)
    if (options?.deferred)
      this.deferred.add(spec.name)
  }

  get(name: string): ToolSpec | undefined {
    return this.specs.get(name)
  }

  names(): string[] {
    return [
      ...this.specs.keys(),
    ]
  }

  isDeferred(name: string): boolean {
    return this.deferred.has(name)
  }

  /** 未注册工具一律按最高档处理(保守默认) */
  requiredFor(name: string): PermissionMode {
    return this.specs.get(name)?.requiredPermission ?? 'dangerFullAccess'
  }

  definitions(allowed?: Set<string>): ToolDefinition[] {
    const defs: ToolDefinition[] = []
    for (const spec of this.specs.values()) {
      if (this.deferred.has(spec.name))
        continue
      if (allowed && !allowed.has(spec.name))
        continue
      defs.push({
        name: spec.name,
        description: spec.description,
        inputSchema: toWebJsonSchema(spec),
      })
    }
    return defs
  }

  /**
   * 关键词检索延迟工具并载入:按 token 命中 name/description(大小写不敏感)。
   * 返回新载入工具的定义(JSON Schema 形式),供模型直接使用。
   */
  searchAndLoad(query: string): { loaded: ToolDefinition[], candidates: string[] } {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean)
    const loaded: ToolDefinition[] = []
    const candidates: string[] = []

    for (const spec of this.specs.values()) {
      if (!this.deferred.has(spec.name))
        continue
      const haystack = `${spec.name} ${spec.description}`.toLowerCase()
      if (tokens.some(token => haystack.includes(token))) {
        this.deferred.delete(spec.name)
        loaded.push({
          name: spec.name,
          description: spec.description,
          inputSchema: toWebJsonSchema(spec),
        })
      }
      else {
        candidates.push(spec.name)
      }
    }
    return { loaded, candidates }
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

/** z.toJSONSchema 对 custom/any 类 schema 会抛错;兜底为宽松 object,不拖垮整个请求 */
function toWebJsonSchema(spec: ToolSpec): object {
  try {
    return z.toJSONSchema(spec.schema)
  }
  catch {
    return { type: 'object', properties: {}, additionalProperties: true }
  }
}

function errorResult(output: string): ToolResult {
  return { output, isError: true }
}
