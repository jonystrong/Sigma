import { describe, expect, it } from 'vitest'
import { UsageTracker } from './usage'

describe('usageTracker', () => {
  it('accumulates across additions including cache counters', () => {
    const tracker = new UsageTracker()
    tracker.add({ inputTokens: 10, outputTokens: 5 })
    tracker.add({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 7 })

    expect(tracker.snapshot()).toEqual({ inputTokens: 11, outputTokens: 7, cacheReadTokens: 7 })
  })

  it('omits zero cache counters', () => {
    const tracker = new UsageTracker()
    tracker.add({ inputTokens: 1, outputTokens: 1 })

    expect(tracker.snapshot()).toEqual({ inputTokens: 1, outputTokens: 1 })
    expect(tracker.snapshot().cacheReadTokens).toBeUndefined()
    expect(tracker.snapshot().cacheCreationTokens).toBeUndefined()
  })

  it('snapshot returns a copy unaffected by later additions', () => {
    const tracker = new UsageTracker()
    const before = tracker.snapshot()
    tracker.add({ inputTokens: 5, outputTokens: 0 })

    expect(before.inputTokens).toBe(0)
    expect(tracker.snapshot().inputTokens).toBe(5)
  })
})
