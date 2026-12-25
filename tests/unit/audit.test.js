import { describe, it, expect } from 'vitest'

import {
  findMissing,
  findOrphaned,
  findDuplicates,
  formatAuditReport
} from '../../lib/audit.js'

const clean = (source) => ({
  counts: { source, indexed: source, coverage: 1.0 },
  discrepancies: { missing: [], orphaned: [], duplicates: [], missingCount: 0, orphanedCount: 0, duplicateCount: 0 }
})

describe('index audit', () => {
  it('finds missing, orphaned and duplicate items', async () => {
    expect(findMissing(new Set(['z', 'a', 'm']), new Set(['a']))).toEqual(['z', 'm'])
    expect(await findOrphaned(new Set(['a', 'b', 'c']), async (id) => id !== 'b')).toEqual(['b'])
    expect(findDuplicates([{ id: 123 }, { id: 'b' }, { id: '123' }, { id: 'c' }, { id: 'b' }, { id: 123 }], 'id'))
      .toEqual([{ id: '123', count: 3 }, { id: 'b', count: 2 }])
  })

  it('reports a clean index as healthy', () => {
    const report = formatAuditReport({ emails: clean(12450), messages: clean(200) })
    expect(report).toContain('✓ Source: 12,450 emails')
    expect(report).toContain('(Perfect!)')
    expect(report).toContain('No issues found')
    expect(report).toContain('Data Sources Audited: 2')
    expect(report).toContain('Health Status: HEALTHY')
  })

  it('lists what is wrong and which sources to rebuild', () => {
    const report = formatAuditReport({
      emails: {
        counts: { source: 100, indexed: 95, coverage: 0.95 },
        discrepancies: {
          missing: [{ filePath: '/path/missing.emlx', subject: 'Lost mail', from: 'a@example.com', date: '2025-01-01', reason: 'Not indexed' }],
          orphaned: [{ filePath: '/deleted/old.emlx', subject: 'Old Email', reason: 'File no longer exists' }],
          duplicates: [],
          missingCount: 5,
          orphanedCount: 1,
          duplicateCount: 0
        }
      },
      messages: {
        counts: { source: 100, indexed: 102, coverage: 1.02 },
        discrepancies: {
          missing: [],
          orphaned: [],
          duplicates: [{ id: '12345', count: 3, text: 'Said twice', sender: 'John Doe' }],
          missingCount: 0,
          orphanedCount: 0,
          duplicateCount: 1
        }
      },
      calendar: clean(10)
    })
    expect(report).toContain('✗ Coverage: 95.0%')
    expect(report).toContain('(5 missing, 1 orphaned, 0 duplicates)')
    expect(report).toContain('/path/missing.emlx')
    expect(report).toContain('Subject: Lost mail')
    expect(report).toContain('/deleted/old.emlx')
    expect(report).toContain('Message ID 12345 indexed 3 times')
    expect(report).toContain('run rebuild_index with sources: ["messages"]')
    expect(report).toMatch(/Missing emails: create the empty file \S+full-email-scan\./)
    expect(report).not.toContain('3-10 minutes')
    expect(report).toContain('✓ calendar: 100.0% coverage (0 issues)')
    expect(report).toContain('Health Status: MINOR ISSUES')
  })

  it('prints calendar titles without meeting links or passcodes', () => {
    const PASS = 'FIXTUREpass1234'
    const title = `Sync https://example.zoom.us/j/1000000001?pwd=${PASS} Passcode: ${PASS}`
    const report = formatAuditReport({
      calendar: {
        counts: { source: 3, indexed: 3, coverage: 1.0 },
        discrepancies: {
          missing: [{ id: '1', title, start: '2026-11-12 09:00', reason: 'Not indexed' }],
          orphaned: [{ id: '2', title, reason: 'Event no longer exists in calendar' }],
          duplicates: [{ id: '3', count: 2, title }],
          missingCount: 1,
          orphanedCount: 1,
          duplicateCount: 1
        }
      }
    })
    expect(report).toContain('Title: Sync https://example.zoom.us/j/1000000001 Passcode: [hidden]')
    expect(report).not.toContain(PASS)
    expect(report).not.toContain('pwd=')
  })
})
