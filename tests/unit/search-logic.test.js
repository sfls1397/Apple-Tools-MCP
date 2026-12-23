import { describe, it, expect } from 'vitest'
import {
  resolvePronouns,
  updateContext,
  formatEmailResults,
  formatUpcomingEventsResults,
  formatRecurringEventsResults,
  formatMessageContactsResults,
  formatFreeTimeResults,
  parseNegation,
  expandQuery,
  extractKeywords
} from '../../search.js'

describe('search.js public helpers', () => {
  it('replaces every pronoun with the last person, the same way on every call', () => {
    updateContext('emails from John', { person: 'John' }, 'mail')
    for (let call = 0; call < 2; call++) {
      expect(resolvePronouns('they sent a report')).toBe('John sent a report')
      expect(resolvePronouns('what did they send to their team')).toBe('what did John send to John team')
      expect(resolvePronouns('emails about Q3')).toBe('emails about Q3')
    }
  })

  it('splits negated words out of a query and keeps the original among its variants', () => {
    expect(parseNegation('budget report -draft NOT Spam')).toEqual({ cleanQuery: 'budget report', negations: ['spam', 'draft'] })
    expect(expandQuery('meeting notes recently')).toEqual(['meeting notes recently', 'meeting notes', 'call notes recently'])
    expect(extractKeywords('the budget report')).toEqual(['budget', 'report'])
  })

  it('shows a source error instead of an empty list', () => {
    expect(formatUpcomingEventsResults({ events: [], error: 'database is locked' })).toContain('database is locked')
    expect(formatRecurringEventsResults({ events: [], error: 'authorization denied' })).toContain('authorization denied')
    expect(formatMessageContactsResults({ error: 'unable to open database' })).toContain('unable to open database')
  })

  it('says when more mail matches exist than were shown', () => {
    const result = { rank: 1, from: 'a@b.com', to: 'c@d.com', subject: 'Hi', date: 'today', preview: 'hello', filePath: '/tmp/x.emlx' }
    const listed = formatEmailResults({ success: true, hasMore: true, showing: 1, results: [{ ...result, score: '0.900' }] })
    expect(listed).toContain('More matches exist')
    for (const line of ['[1]', 'Score: 0.900', 'From: a@b.com\nTo: c@d.com\nSubject: Hi\nDate: today', '\n---']) {
      expect(listed).toContain(line)
    }
    expect(formatEmailResults({ success: true, showing: 1, results: [result] })).not.toContain('More matches exist')
  })

  it('prints each free slot and the total in hours and minutes', () => {
    const text = formatFreeTimeResults({
      success: true,
      date: 'Monday, January 15, 2024',
      workingHours: '9:00 AM - 5:00 PM',
      totalEvents: 3,
      freeSlots: [{ start: '9:00 AM', end: '9:45 AM', duration: 45 }, { start: '2:00 PM', end: '5:00 PM', duration: 180 }],
      totalFreeMinutes: 225
    })
    expect(text).toContain('Working hours: 9:00 AM - 5:00 PM')
    expect(text).toContain('9:00 AM - 9:45 AM (45m)')
    expect(text).toContain('2:00 PM - 5:00 PM (3h 0m)')
    expect(text).toContain('Total free time: 3h 45m')
  })
})
