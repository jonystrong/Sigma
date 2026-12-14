import type { ToolSpec } from './types'
// @env node
import { z } from 'zod'
import { defineTool } from './registry'

const SEARCH_TIMEOUT_MS = 15000

interface SearchResult { title: string, url: string, snippet: string }

function parseResults(html: string): SearchResult[] {
  const results: SearchResult[] = []
  const seen = new Set<string>()
  // DDG lite 风格:结果链接 + 相邻摘要;容忍结构差异,提取不到就如实报错
  const linkRe = /<a[^>]+class=["']?result-link[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  const snippetRe = /class=["']?result-snippet[^>]*>([\s\S]*?)<\/t[di]/gi
  const snippets = [
    ...html.matchAll(snippetRe),
  ].map(m => stripTags(m[1] ?? ''))

  let index = 0
  for (const match of html.matchAll(linkRe)) {
    const url = match[1] ?? ''
    const title = stripTags(match[2] ?? '')
    if (!url.startsWith('http') || seen.has(url))
      continue
    seen.add(url)
    results.push({ title, url, snippet: snippets[index] ?? '' })
    index++
    if (results.length >= 8)
      break
  }
  return results
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, '').trim()
}

/**
 * web_search:默认 DDG lite 端点;endpoint 参数供测试注入本地服务器。
 * 抓取是脆弱的 HTML 解析,零结果时如实返回失败而不是硬编码假数据。
 */
export function createWebSearchTool(endpoint = 'https://lite.duckduckgo.com/lite/'): ToolSpec {
  return defineTool({
    name: 'web_search',
    description: [
      'Search the web and return up to 8 results {title, url, snippet}.',
      'Use: finding pages when no URL is known; then fetch them with web_fetch.',
      'Output: JSON {count, results}.',
    ].join(' '),
    schema: z.object({
      query: z.string().min(1).describe('Search query'),
    }),
    requiredPermission: 'dangerFullAccess',
    sensitivity: 'sensitive',
    async execute(input, ctx) {
      const target = `${endpoint}?q=${encodeURIComponent(input.query)}`
      const signals = [
        AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      ]
      if (ctx.signal)
        signals.push(ctx.signal)

      let response: Response
      try {
        response = await fetch(target, {
          signal: AbortSignal.any(signals),
        })
      }
      catch (err) {
        return {
          output: JSON.stringify({
            error: 'search_failed',
            reason: err instanceof Error
              ? err.message
              : String(err),
          }),
          isError: true,
        }
      }
      if (!response.ok) {
        return {
          output: JSON.stringify({ error: 'http_error', status: response.status }),
          isError: true,
        }
      }

      const results = parseResults(await response.text())
      if (results.length === 0) {
        return {
          output: JSON.stringify({ error: 'no_results_parsed', fallbackReason: '搜索页结构解析失败或无结果', endpoint }),
          isError: true,
        }
      }

      return {
        output: JSON.stringify({ count: results.length, results }),
        meta: { count: results.length },
      }
    },
  })
}

export const webSearchTool = createWebSearchTool()
