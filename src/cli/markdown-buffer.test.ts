import { describe, expect, it } from 'vitest'
import { MarkdownSafeBuffer } from './markdown-buffer'

describe('markdownSafeBuffer', () => {
  it('holds partial lines and emits only complete lines', () => {
    const buffer = new MarkdownSafeBuffer()
    expect(buffer.push('hel')).toBe('')
    expect(buffer.push('lo\nwo')).toBe('hello\n')
    expect(buffer.push('rld')).toBe('')
    expect(buffer.flush()).toBe('world')
  })

  it('never splits a fenced code line mid-marker', () => {
    const buffer = new MarkdownSafeBuffer()
    expect(buffer.push('```ts\nconst a')).toBe('```ts\n')
    expect(buffer.flush()).toBe('const a')
  })

  it('flushes everything at message end', () => {
    const buffer = new MarkdownSafeBuffer()
    buffer.push('no trailing newline')
    expect(buffer.flush()).toBe('no trailing newline')
    expect(buffer.flush()).toBe('')
  })
})
