import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getDateRange, getLocalDayBounds, parseNaturalDate } from '../../search.js'

const at = (year, month, day) => new Date(year, month - 1, day).getTime()

describe('local days', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'America/Chicago')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2024, 0, 15, 22, 30))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('reads a named day as local midnight of that day, late in the evening too', () => {
    expect(['2024-01-15', 'today', 'yesterday', 'tomorrow'].map(parseNaturalDate))
      .toEqual([at(2024, 1, 15), at(2024, 1, 15), at(2024, 1, 14), at(2024, 1, 16)])
    expect(['not a date', '', undefined].map(parseNaturalDate)).toEqual([null, null, null])
  })

  it('ends a day window at the next local midnight, on clock-change days and at month end', () => {
    const days = [
      ['2024-03-10', at(2024, 3, 10), at(2024, 3, 11)],
      ['2024-11-03', at(2024, 11, 3), at(2024, 11, 4)],
      ['2024-02-29', at(2024, 2, 29), at(2024, 3, 1)]
    ]
    for (const [day, start, end] of days) {
      expect(getDateRange(day)).toEqual({ start, end })
      expect(getLocalDayBounds(day)).toEqual({ start, end })
    }
  })
})
