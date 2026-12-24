
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const MAC_EPOCH = 978307200
const mac = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime() / 1000 - MAC_EPOCH
const BRIEF_TIME = new Date(Date.UTC(2026, 10, 12, 13, 0, 0))
const EVENING = new Date(Date.UTC(2026, 10, 13, 3, 30))

const SCHEMA = `
CREATE TABLE Calendar (ROWID INTEGER PRIMARY KEY, title TEXT);
CREATE TABLE Location (ROWID INTEGER PRIMARY KEY, title TEXT);
CREATE TABLE CalendarItem (ROWID INTEGER PRIMARY KEY, summary TEXT, location_id INTEGER, start_date REAL, start_tz TEXT,
  end_date REAL, all_day INTEGER, calendar_id INTEGER, has_recurrences INTEGER, unique_identifier TEXT);
CREATE TABLE OccurrenceCache (day REAL, event_id INTEGER, calendar_id INTEGER, store_id INTEGER, occurrence_date REAL,
  occurrence_start_date REAL, occurrence_end_date REAL, latest_possible_alarm REAL, earliest_possible_alarm REAL, next_reminder_date REAL);
CREATE TABLE Recurrence (ROWID INTEGER PRIMARY KEY, owner_id INTEGER);
INSERT INTO Calendar VALUES (1, 'Calendar'), (2, 'US Holidays'), (3, 'Found in Mail'), (4, 'Night');
`

const item = (id, title, start, end, { tz = 'America/Chicago', allDay = 0, cal = 1, rec = 0 } = {}) =>
  `INSERT INTO CalendarItem VALUES (${id}, ${title === null ? 'NULL' : `'${title}'`}, NULL, ${start}, '${tz}', ${end}, ${allDay}, ${cal}, ${rec}, 'uid-${id}');`
const occurrence = (day, id, start, end) =>
  `INSERT INTO OccurrenceCache (day, event_id, calendar_id, store_id, occurrence_date, occurrence_end_date) VALUES (${day}, ${id}, 1, 1, ${start}, ${end});`

function nov12Sql() {
  const allDay = { tz: '_float', allDay: 1 }
  return SCHEMA + [
    item(1, 'Take NAD+', mac(2026, 10, 21), mac(2026, 10, 21, 23, 59, 59), { ...allDay, rec: 1 }),
    item(2, 'Dinner', mac(2026, 11, 12, 18, 30), mac(2026, 11, 12, 19, 30)),
    item(3, 'Phone call', mac(2026, 11, 12, 20), mac(2026, 11, 12, 21)),
    item(4, 'Veterans Day', mac(2026, 11, 11), mac(2026, 11, 11, 23, 59, 59), { ...allDay, cal: 2, rec: 1 }),
    item(5, 'Book club', mac(2026, 11, 13, 20), mac(2026, 11, 13, 21), { rec: 1 }),
    occurrence(mac(2026, 10, 21), 1, mac(2026, 10, 21), mac(2026, 10, 21, 23, 59, 59)),
    occurrence(mac(2026, 11, 11), 4, mac(2026, 11, 11), mac(2026, 11, 11, 23, 59, 59)),
    occurrence(mac(2026, 11, 12), 1, mac(2026, 11, 12), mac(2026, 11, 12, 23, 59, 59)),
    occurrence(mac(2026, 11, 12), 2, mac(2026, 11, 12, 18, 30), mac(2026, 11, 12, 19, 30)),
    occurrence(mac(2026, 11, 12), 3, mac(2026, 11, 12, 20), mac(2026, 11, 12, 21)),
    occurrence(mac(2026, 11, 13), 5, mac(2026, 11, 13, 20), mac(2026, 11, 13, 21)),
    occurrence(mac(2026, 11, 16), 1, mac(2026, 11, 16), mac(2026, 11, 16, 23, 59, 59)),
  ].join('\n')
}

function overlapSql() {
  const allDay = { tz: '_float', allDay: 1 }
  const rows = []
  const add = (id, title, start, end, days, options) => {
    rows.push(item(id, title, start, end, options))
    for (const [y, mo, d] of days) rows.push(occurrence(mac(y, mo, d), id, start, end))
  }
  const aug2 = [[2026, 8, 2]]
  add(1, 'Late show', mac(2026, 8, 2, 20), mac(2026, 8, 2, 21), aug2, { rec: 1 })
  add(2, 'Festival', mac(2026, 8, 1, 10), mac(2026, 8, 3, 18), [[2026, 8, 1], [2026, 8, 2], [2026, 8, 3]])
  add(3, 'Early call', mac(2026, 8, 2, 7), mac(2026, 8, 2, 8), aug2)
  add(4, 'Suggested thing', mac(2026, 8, 2, 9), mac(2026, 8, 2, 10), aug2, { cal: 3 })
  add(5, '', mac(2026, 8, 2, 11), mac(2026, 8, 2, 12), aug2)
  add(6, null, mac(2026, 8, 2, 13), mac(2026, 8, 2, 14), aug2)
  add(7, 'Night shift', mac(2026, 9, 1, 23), mac(2026, 9, 2, 1), [[2026, 9, 1]], { cal: 4 })
  add(8, 'Night off', mac(2026, 9, 2), mac(2026, 9, 2, 23, 59, 59), [[2026, 9, 2]], { ...allDay, cal: 4 })
  add(9, 'Trip', mac(2026, 8, 22), mac(2026, 8, 23, 23, 59, 59), [[2026, 8, 22], [2026, 8, 23]], allDay)
  add(10, 'Spring break', mac(2026, 3, 7), mac(2026, 3, 9, 23, 59, 59), [[2026, 3, 7], [2026, 3, 8], [2026, 3, 9]], allDay)
  add(11, 'Daily pill', mac(2026, 3, 1), mac(2026, 3, 1, 23, 59, 59), [], { ...allDay, rec: 1 })
  rows.push(occurrence(mac(2026, 3, 8), 11, mac(2026, 3, 8), mac(2026, 3, 8, 23, 59, 59)))
  return SCHEMA + rows.join('\n')
}

let home, calendarDir, calendarDb, savedHome, savedTz, indexer, search

function writeDb(sql) {
  fs.rmSync(calendarDir, { recursive: true, force: true })
  fs.mkdirSync(calendarDir, { recursive: true })
  if (sql === null) return
  const made = spawnSync('sqlite3', [calendarDb], { input: sql, encoding: 'utf8' })
  expect(made.status, made.stderr).toBe(0)
}

beforeAll(async () => {
  savedHome = process.env.HOME
  savedTz = process.env.TZ
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'apple-tools-calendar-today-'))
  calendarDir = path.join(home, 'Library', 'Group Containers', 'group.com.apple.calendar')
  calendarDb = path.join(calendarDir, 'Calendar.sqlitedb')
  process.env.TZ = 'America/Chicago'
  process.env.HOME = home
  vi.resetModules()
  indexer = await import('../../indexer.js')
  search = await import('../../search.js')
})

afterAll(() => {
  process.env.HOME = savedHome
  if (savedTz === undefined) delete process.env.TZ
  else process.env.TZ = savedTz
  vi.resetModules()
  fs.rmSync(home, { recursive: true, force: true })
})

afterEach(() => {
  vi.useRealTimers()
})

function at(time) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(time)
}

describe('calendar reads', () => {
  it('calendar_upcoming keeps every event on the current day, morning and evening', () => {
    writeDb(nov12Sql())
    at(BRIEF_TIME)
    const result = indexer.getUpcomingEvents(10)
    expect(result.error).toBeUndefined()
    const titles = result.events.map((e) => e.title)
    expect(titles).toEqual(['Take NAD+', 'Dinner', 'Phone call', 'Book club', 'Take NAD+'])
    expect(result.events.slice(0, 3).map((e) => e.start)).toEqual(['2026-11-12 00:00:00', '2026-11-12 18:30:00', '2026-11-12 20:00:00'])
    expect(result.events[0].isAllDay).toBe(1)
    const text = search.formatUpcomingEventsResults(result)
    expect(text.indexOf('Take NAD+')).toBeLessThan(text.indexOf('Book club'))

    at(EVENING)
    expect(indexer.getUpcomingEvents(3).events.map((e) => e.title)).toEqual(['Take NAD+', 'Dinner', 'Phone call'])
  })

  it('calendar_recurring counts today\'s occurrence, morning and evening', () => {
    writeDb(nov12Sql() + `
      INSERT INTO Recurrence VALUES (1, 1), (2, 4), (3, 5);`)
    at(BRIEF_TIME)
    const result = indexer.getRecurringEvents(10)
    expect(result.error).toBeUndefined()
    expect(result.events.map((e) => e.title)).toEqual(['Take NAD+', 'Book club'])
    expect(result.events[0].start).toBe('2026-11-12 00:00:00')
    expect(result.events[0].occurrenceCount).toBe(2)
    expect(result.events[1].start).toBe('2026-11-13 20:00:00')
    expect(search.formatRecurringEventsResults(result)).toContain('Next: 2026-11-12 00:00:00')

    at(EVENING)
    expect(indexer.getRecurringEvents(10).events.find((e) => e.title === 'Take NAD+').start).toBe('2026-11-12 00:00:00')
  })

  it('calendar_date lists each event touching the day once, in start order, and leaves no copy behind', async () => {
    writeDb(overlapSql())
    const day = async (date) => (await search.getCalendarDateResults(date)).results
    const titles = async (date) => (await day(date)).map((e) => e.title)

    expect(await titles('2026-08-02')).toEqual(['Festival', 'Early call', 'Late show'])
    expect(await titles('2026-09-02')).toEqual(['Night shift', 'Night off'])
    const [trip] = await day('2026-08-23')
    expect([trip.title, trip.startTimestamp]).toEqual(['Trip', new Date(2026, 7, 22).getTime()])
    const [springBreak] = await day('2026-03-09')
    expect([springBreak.title, springBreak.startTimestamp]).toEqual(['Spring break', new Date(2026, 2, 7).getTime()])
    const pill = (await day('2026-03-08')).find((e) => e.title === 'Daily pill')
    expect(pill.startTimestamp).toBe(new Date(2026, 2, 8).getTime())
    expect(await titles('2026-11-14')).toEqual([])

    expect(fs.readdirSync('/tmp').filter((f) => f.startsWith(`${indexer.CALENDAR_TMP_PREFIX}${process.pid}-`))).toEqual([])
  })

  it('calendar_free_time blocks only the part of an overnight event inside the day, and no all-day event', async () => {
    writeDb(overlapSql())
    const slots = async (date) => {
      const free = await search.calculateFreeTime(date, { startHour: 0, endHour: 24, calendarName: 'Night' })
      expect(free.success).toBe(true)
      return free.freeSlots.map((s) => [s.start, s.duration])
    }
    expect(await slots('2026-09-01')).toEqual([['12:00 AM', 23 * 60]])
    expect(await slots('2026-09-02')).toEqual([['1:00 AM', 23 * 60]])
    const whole = await search.calculateFreeTime('2026-09-03', { startHour: 0, endHour: 24, calendarName: 'Night' })
    expect([whole.freeSlots[0].end, whole.workingHours]).toEqual(['12:00 AM', '12:00 AM - 12:00 AM'])
  })

  it('a calendar that cannot be read is an error, never an empty day', async () => {
    const unreadable = {
      'no database': null,
      'a database with an empty OccurrenceCache': SCHEMA,
      'a database with no OccurrenceCache table': 'CREATE TABLE Calendar (ROWID INTEGER PRIMARY KEY, title TEXT);',
    }
    for (const [name, sql] of Object.entries(unreadable)) {
      writeDb(sql)
      const date = await search.getCalendarDateResults('2026-11-12')
      expect(date.success, name).toBe(false)
      expect(() => search.requireCalendarRead(date), name).toThrow(/calendar/i)
      const free = await search.calculateFreeTime('2026-11-12')
      expect(free.success, name).toBe(false)
      expect(() => search.requireCalendarRead(free), name).toThrow()
      const upcoming = indexer.getUpcomingEvents(5)
      expect(upcoming.error, name).toBeTruthy()
      expect(() => search.requireCalendarRead(upcoming), name).toThrow(/upcoming/i)
      const recurring = indexer.getRecurringEvents(5)
      expect(() => search.requireCalendarRead(recurring, 'recurring'), name).toThrow(/recurring/i)
    }
  })
})
