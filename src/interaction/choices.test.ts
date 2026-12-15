import { describe, expect, it } from 'vitest'
import { normalizeOptions, toChoiceRequest } from './choices'

describe('normalizeOptions', () => {
  it('moves the recommended option first and highlights exactly one', () => {
    const result = normalizeOptions([
      { id: 'a', label: '方案 A' },
      { id: 'b', label: '方案 B', recommended: true },
      { id: 'c', label: '方案 C' },
    ])

    expect(result.map(option => option.id)).toEqual(['b', 'a', 'c'])
    expect(result.filter(option => option.recommended)).toHaveLength(1)
    expect(result[0]?.recommended).toBe(true)
  })

  it('treats the first option as recommended when the model forgot to flag it', () => {
    const result = normalizeOptions([
      { id: 'a', label: '方案 A' },
      { id: 'b', label: '方案 B' },
    ])

    expect(result[0]).toMatchObject({ id: 'a', recommended: true })
    expect(result[1]?.recommended).toBe(false)
  })

  it('drops blank/duplicate entries and caps at four options', () => {
    const result = normalizeOptions([
      { id: '', label: '空 id' },
      { id: 'a', label: 'A' },
      { id: 'a', label: 'A again' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' },
      { id: 'd', label: 'D' },
      { id: 'e', label: 'E' },
    ])

    expect(result.map(option => option.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('returns empty for unusable input', () => {
    expect(normalizeOptions([])).toEqual([])
    expect(normalizeOptions([
      { id: '', label: 'x' },
    ])).toEqual([])
  })
})

describe('toChoiceRequest', () => {
  it('normalizes tool input into a choice request', () => {
    expect(toChoiceRequest({
      question: '  用哪种方案?  ',
      options: [
        {
          id: 'a',
          label: ' A ',
          description: ' 快 ',
          recommended: true,
        },
        { id: 'b', label: 'B' },
      ],
    })).toEqual({
      question: '用哪种方案?',
      options: [
        {
          id: 'a',
          label: 'A',
          description: '快',
          recommended: true,
        },
        { id: 'b', label: 'B', recommended: false },
      ],
    })
  })

  it('rejects malformed input', () => {
    expect(toChoiceRequest(null)).toBeNull()
    expect(toChoiceRequest({ question: 'x' })).toBeNull()
    expect(toChoiceRequest({ question: 'x', options: 'nope' })).toBeNull()
  })
})
