
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { stripUrlQueries, maskPasscodes, hideMeetingSecrets } from '../../lib/urlQuery.js'
import {
  formatCalendarResults,
  formatUpcomingEventsResults,
  formatWeekEventsResults,
  formatRecurringEventsResults
} from '../../search.js'

const PASS = 'FIXTUREpass1234'
const ZOOM = `https://example.zoom.us/j/1000000001?pwd=${PASS}`

describe('stripUrlQueries', () => {
  const cases = [
    [ZOOM, 'https://example.zoom.us/j/1000000001'],
    [`Join: ${ZOOM} (passcode inside)`, 'Join: https://example.zoom.us/j/1000000001 (passcode inside)'],
    [`(${ZOOM})`, '(https://example.zoom.us/j/1000000001)'],
    [`<${ZOOM}>`, '<https://example.zoom.us/j/1000000001>'],
    [`zoommtg://example.zoom.us/join?confno=1000000001&pwd=${PASS}`, 'zoommtg://example.zoom.us/join'],
    [`example.zoom.us/j/1000000001?pwd=${PASS}`, 'example.zoom.us/j/1000000001'],
    [`www.example.com?pwd=${PASS}`, 'www.example.com'],
    [`https://teams.example.com/l/meetup-join/19%3ameeting_X/0?context=%7b%22Tid%22%3a%22${PASS}%22%7d`, 'https://teams.example.com/l/meetup-join/19%3ameeting_X/0'],
    [`https://example.com/page#${PASS}`, 'https://example.com/page'],
    [`A: https://a.example.com/x?p=${PASS} B: https://b.example.com/y?q=${PASS}`, 'A: https://a.example.com/x B: https://b.example.com/y'],
  ]

  it('drops the query and fragment from every URL and leaves other text alone', () => {
    for (const [input, want] of cases) {
      expect(stripUrlQueries(input), input).toBe(want)
    }
    for (const text of [
      'Dinner?',
      'Lunch at 12:30? Maybe 1:00 p.m./1:30 p.m.?',
      'Q&A w/ the team?',
      'https://meet.example.com/abc-defg-hij',
      'Conference Room 4B',
      '',
      null,
      undefined,
    ]) {
      expect(stripUrlQueries(text)).toBe(text)
    }
  })
})

describe('calendar formatters print titles and locations without URL queries', () => {
  const event = {
    title: `Standup ${ZOOM}`,
    location: `Zoom: ${ZOOM}`,
    start: '2026-11-12 09:00:00',
    end: '2026-11-12 09:30:00',
    calendar: 'Calendar',
    isAllDay: 0,
    occurrenceCount: 3,
  }

  it('calendar date, search, upcoming, week and recurring replies hide the query', () => {
    const replies = [
      formatCalendarResults({ success: true, date: 'Thursday, November 12, 2026', results: [{ ...event, index: 1, eventId: 'uid-1', isAllDay: false }] }),
      formatUpcomingEventsResults({ events: [event], showing: 1, hasMore: false }),
      formatWeekEventsResults({ events: [event], weekLabel: 'This Week', dateRange: 'Mon Nov 9 - Sun Nov 15' }),
      formatRecurringEventsResults({ events: [event], showing: 1, hasMore: false }),
    ]
    for (const text of replies) {
      expect(text).toContain('Standup https://example.zoom.us/j/1000000001')
      expect(text).not.toContain(PASS)
    }
    for (const text of replies.slice(0, 2)) {
      expect(text).toContain('Location: Zoom: https://example.zoom.us/j/1000000001')
    }
  })
})

describe('smart_search and person_search print calendar titles and locations without URL queries', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.js'), 'utf8')
  const body = (name) => {
    const start = src.indexOf(`function ${name}(`)
    expect(start).toBeGreaterThan(-1)
    return src.slice(start, src.indexOf('\n}\n', start))
  }

  it('smart_search and person_search formatters pass titles and locations through hideMeetingSecrets', () => {
    const smart = body('formatSmartSearchResults')
    expect(smart).toContain('group.calendar.map(c => hideMeetingSecrets(c.title))')
    expect(smart).toContain('Event: ${hideMeetingSecrets(r.title)}')
    expect(smart).toContain('Location: ${hideMeetingSecrets(r.location)}')
    expect(smart).not.toMatch(/\$\{r\.(title|location)\}/)
    const person = body('formatPersonSearchResults')
    expect(person).toContain('${hideMeetingSecrets(r.title)}')
    expect(person).not.toMatch(/\$\{r\.(title|location)\}/)
  })
})

describe('maskPasscodes', () => {
  const cases = [
    [`Passcode: ${PASS}`, 'Passcode: [hidden]'],
    [`Meeting ID: 100 000 0001 Passcode: ${PASS}`, 'Meeting ID: 100 000 0001 Passcode: [hidden]'],
    [`Meeting password: ${PASS}`, 'Meeting password: [hidden]'],
    [`Numeric passcode: ${PASS}`, 'Numeric passcode: [hidden]'],
    [`The password is ${PASS}`, 'The password is [hidden]'],
    [`pwd=${PASS}`, 'pwd=[hidden]'],
    [`PIN: ${PASS}#`, 'PIN: [hidden]'],
    [`Password:\n${PASS}`, 'Password:\n[hidden]'],
    ['+15550100,,1000000001#,,,,*424242# US', '+15550100,,1000000001#,,,,*[hidden]# US'],
    [`Passcode ${PASS}`, 'Passcode [hidden]'],
    [`Enter meeting passcode ${PASS} when prompted`, 'Enter meeting passcode [hidden] when prompted'],
    [`Host key: ${PASS}`, 'Host key: [hidden]'],
    [`Access code: ${PASS}`, 'Access code: [hidden]'],
    [`Access code ${PASS}`, 'Access code [hidden]'],
    [`PIN is ${PASS}#`, 'PIN is [hidden]'],
    [`Meeting PIN: ${PASS}`, 'Meeting PIN: [hidden]'],
    [`Passcode\uFF1A${PASS}`, 'Passcode\uFF1A[hidden]'],
    [`PIN\uFF1A ${PASS}`, 'PIN\uFF1A [hidden]'],
  ]

  it('hides the passcode after each label and in a dial string, and leaves ordinary text alone', () => {
    for (const [input, want] of cases) {
      expect(maskPasscodes(input), input).toBe(want)
    }
    for (const text of [
      'Pin the doc to the channel',
      'Bring your password manager',
      'Meeting ID: 100 000 0001',
      'Dial +15550100,,1000000001# US',
      'Password reset meeting tomorrow',
      'Passcode required for the call',
      'The pin is in the drawer',
      'Access code required at the gate',
      'Host key holders meet at noon',
      'Teams one tap +15550100,,100000001# US',
      '',
      null,
    ]) {
      expect(maskPasscodes(text)).toBe(text)
    }
    const notes = `Join https://example.zoom.us/j/1000000001?pwd=${PASS}\nPasscode: ${PASS}\nAgenda: budget review`
    expect(hideMeetingSecrets(notes)).toBe('Join https://example.zoom.us/j/1000000001\nPasscode: [hidden]\nAgenda: budget review')
  })

  it('stays fast on a long run of commas (no quadratic dial-string scan)', () => {
    const text = ','.repeat(30000)
    const started = Date.now()
    expect(maskPasscodes(text)).toBe(text)
    expect(Date.now() - started).toBeLessThan(500)
  })
})

describe('calendar_search prints event notes without passcodes', () => {
  it('formatCalendarResults hides URL queries and passcode lines in notes', () => {
    const text = formatCalendarResults({
      success: true,
      results: [{
        rank: 1,
        title: 'Planning',
        calendar: 'Work',
        start: '2026-11-12 09:00:00',
        end: '2026-11-12 09:30:00',
        location: '',
        notes: `Join Zoom ${ZOOM}\nMeeting ID: 100 000 0001\nPasscode: ${PASS}\nOne tap: +15550100,,1000000001#,,,,*424242#`,
      }],
    })
    expect(text).toContain('Notes: Join Zoom https://example.zoom.us/j/1000000001')
    expect(text).toContain('Meeting ID: 100 000 0001')
    expect(text).toContain('Passcode: [hidden]')
    expect(text).not.toContain(PASS)
    expect(text).not.toContain('424242')
    expect(text).not.toContain('pwd=')
  })
})
