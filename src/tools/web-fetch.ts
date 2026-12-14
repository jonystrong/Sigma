// @env node
import process from 'node:process'
import { z } from 'zod'
import { truncateWithNote } from './fs-utils'
import { defineTool } from './registry'

const FETCH_TIMEOUT_MS = 30000
const LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
])

function isLocalHost(url: URL): boolean {
  return LOCAL_HOSTS.has(url.hostname.toLowerCase())
}

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, '\'')
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const webFetchTool = defineTool({
  name: 'web_fetch',
  description: [
    'Fetch a web page over HTTPS and return its text (HTML is tag-stripped; not full markdown).',
    'Use: reading public pages/docs when the user gives a URL. Non-HTTPS and non-loopback HTTP URLs are rejected; loopback needs SIGMA_ALLOW_LOCAL_FETCH=1.',
    'Do NOT use for search (use web_search) or local files (use read_file).',
    'Output: JSON {url, status, format, text}; text is truncated with a note.',
  ].join(' '),
  schema: z.object({
    url: z.string().url().describe('Absolute URL to fetch'),
  }),
  requiredPermission: 'dangerFullAccess',
  sensitivity: 'sensitive',
  async execute(input, ctx) {
    let url: URL
    try {
      url = new URL(input.url)
    }
    catch {
      return {
        output: JSON.stringify({ error: 'invalid_url', url: input.url }),
        isError: true,
      }
    }

    const allowLocal = ctx.env.SIGMA_ALLOW_LOCAL_FETCH === '1' || process.env.SIGMA_ALLOW_LOCAL_FETCH === '1'
    if (url.protocol !== 'https:' && !(isLocalHost(url) && allowLocal)) {
      return {
        output: JSON.stringify({
          error: 'unsupported_scheme',
          url: input.url,
          reason: url.protocol !== 'https:'
            ? '仅接受 https(本机回环地址可用 SIGMA_ALLOW_LOCAL_FETCH=1 放行)'
            : '本机地址默认拒绝,设 SIGMA_ALLOW_LOCAL_FETCH=1 放行',
        }),
        isError: true,
      }
    }

    const signals = [
      AbortSignal.timeout(FETCH_TIMEOUT_MS),
    ]
    if (ctx.signal)
      signals.push(ctx.signal)

    let response: Response
    try {
      response = await fetch(url, {
        signal: AbortSignal.any(signals),
        redirect: 'follow',
      })
    }
    catch (err) {
      return {
        output: JSON.stringify({
          error: 'fetch_failed',
          url: input.url,
          reason: err instanceof Error
            ? err.message
            : String(err),
        }),
        isError: true,
      }
    }

    if (!response.ok) {
      return {
        output: JSON.stringify({ error: 'http_error', status: response.status, url: response.url }),
        isError: true,
      }
    }

    const contentType = response.headers.get('content-type') ?? ''
    const body = await response.text()

    let format = 'text'
    let text = body
    if (contentType.includes('html') || /^\s*<!doctype html|<html/i.test(body)) {
      format = 'html-stripped'
      text = stripHtml(body)
    }

    const { text: clipped, truncated } = truncateWithNote(text)
    return {
      output: JSON.stringify({
        url: response.url,
        status: response.status,
        format,
        fallbackReason: format === 'html-stripped'
          ? 'HTML 仅做标签剥离,未转完整 markdown'
          : undefined,
        truncated,
        text: clipped,
      }),
      meta: { status: response.status, bytes: body.length },
    }
  },
})
