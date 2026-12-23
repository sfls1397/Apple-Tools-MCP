import { describe, it, expect } from 'vitest'
import path from 'path'
import {
  classifyGrantStatus,
  exitCodeForGrants,
  detectExecPathMismatch,
  formatExecPathMismatchWarn,
  probeFullDiskAccess,
  runPermissionsCommand
} from '../../lib/permissions.js'
import { SYSTEM_EVENTS_STICKY_DENY_GUIDANCE } from '../../lib/appleScript.js'
import {
  buildMailAutomationProbeScript,
  buildSystemEventsAutomationProbeScript,
  isSystemEventsAutomationProbeScript
} from '../../lib/mailWrite.js'
import { buildMessagesAutomationProbeScript } from '../../lib/messagesWrite.js'
import { buildContactsAutomationProbeScript } from '../../lib/contactsWrite.js'
import { buildCalendarAutomationProbeScript } from '../../lib/calendarWrite.js'


describe('probe scripts are live Apple Events, not dry_run', () => {
  it('proves each grant with a real Apple Event that never sends or creates an event', () => {
    const scripts = {
      mail: buildMailAutomationProbeScript(),
      messages: buildMessagesAutomationProbeScript(),
      contacts: buildContactsAutomationProbeScript(),
      calendar: buildCalendarAutomationProbeScript(),
      systemEvents: buildSystemEventsAutomationProbeScript()
    }
    for (const [name, script] of Object.entries(scripts)) {
      expect(script, name).not.toContain('send ')
      expect(script, name).not.toContain('keystroke')
      expect(script, name).not.toContain('make new event')
      expect(script, name).not.toContain('dry_run')
    }
    expect(scripts.mail).toContain('delete probe')
    expect(scripts.contacts).toContain('delete probe')
    expect(isSystemEventsAutomationProbeScript(scripts.systemEvents)).toBe(true)
    expect(scripts.systemEvents).toContain('count of UI elements')
  })
})

describe('grant classification and fail-closed exit', () => {
  it('treats success as granted and TCC/timeout as missing', () => {
    expect(classifyGrantStatus({ ok: true, message: 'ok' })).toBe('granted')
    expect(classifyGrantStatus({ ok: false, kind: 'tcc', message: 'denied' })).toBe('missing')
    expect(classifyGrantStatus({ ok: false, kind: 'timeout', message: 'ETIMEDOUT' })).toBe('missing')
    expect(classifyGrantStatus({ ok: false, kind: 'attribution', message: 'refused' })).toBe('missing')
    expect(classifyGrantStatus({
      ok: false,
      message: 'mail_automation_probe failed — TCC / Automation deny for node → Mail'
    })).toBe('missing')
    expect(classifyGrantStatus({
      ok: false,
      kind: 'attribution',
      message: 'The app is installed, so this is an Automation / responsible-process problem rather than a missing app'
    })).toBe('missing')
    expect(classifyGrantStatus({
      ok: false,
      message: 'The app is installed, so this is an Automation / responsible-process problem rather than a missing app'
    })).toBe('missing')
    expect(classifyGrantStatus({
      ok: false,
      message: 'system_events_automation_probe failed — ACCESSIBILITY_DENIED'
    })).toBe('missing')
    expect(classifyGrantStatus({
      ok: false,
      message: 'GUI_SCRIPTING_UNAVAILABLE'
    })).toBe('missing')
    expect(classifyGrantStatus({
      ok: false,
      kind: 'tcc',
      message: `system_events_automation_probe failed — ${SYSTEM_EVENTS_STICKY_DENY_GUIDANCE}`
    })).toBe('missing')
    expect(classifyGrantStatus({ ok: false, kind: 'unknown', message: 'disk full' })).toBe('error')
    expect(classifyGrantStatus({ ok: false, kind: 'app_not_running', message: 'Contacts.app was not running' })).toBe('error')
  })

  it('exits non-zero unless every required grant is present', () => {
    expect(exitCodeForGrants({
      Contacts: 'granted', Calendar: 'granted', Mail: 'granted', Messages: 'granted', 'System Events': 'granted'
    })).toBe(0)
    expect(exitCodeForGrants({
      Contacts: 'granted', Calendar: 'granted', Mail: 'granted', Messages: 'granted', 'System Events': 'missing'
    })).toBe(1)
    expect(exitCodeForGrants({
      Contacts: 'granted', Calendar: 'granted', Mail: 'granted', Messages: 'missing'
    })).toBe(1)
    expect(exitCodeForGrants({
      Contacts: 'granted', Calendar: 'error', Mail: 'granted', Messages: 'granted', 'System Events': 'granted'
    })).toBe(1)
    expect(exitCodeForGrants({})).toBe(1)
  })
})

describe('Full Disk Access advisory', () => {
  it('reports FDA as advisory and never as a required grant', () => {
    expect(probeFullDiskAccess({ home: '' }).status).toBe('skipped')
    expect(probeFullDiskAccess({
      home: '/no/such/home',
      accessFn: () => { const err = new Error('missing'); err.code = 'ENOENT'; throw err }
    }).status).toBe('skipped')

    const denied = probeFullDiskAccess({
      home: '/Users/example',
      accessFn: () => { const err = new Error('denied'); err.code = 'EPERM'; throw err }
    })
    expect(denied.status).toBe('missing')
    expect(denied.message).toContain('Full Disk Access')

    const ok = probeFullDiskAccess({
      home: '/Users/example',
      accessFn: () => undefined
    })
    expect(ok.status).toBe('readable')
  })
})

describe('runPermissionsCommand', () => {
  const granted = () => ({ ok: true, message: 'already allowed' })
  const allGrantedProbes = {
    Contacts: granted,
    Calendar: granted,
    Mail: granted,
    Messages: granted,
    'System Events': granted
  }

  it('fails closed and reports the probed binary and each surface when one grant is missing', async () => {
    const lines = []
    const execPath = '/Users/example/.local/node/bin/node'
    const code = await runPermissionsCommand({
      execPath,
      argv: [execPath, '/Users/example/.local/node/bin/apple-tools-mcp', 'permissions'],
      existsSync: () => false,
      realpathSync: (p) => p,
      version: '2.0.10',
      stdout: (line) => lines.push(line),
      probes: {
        Contacts: () => ({ ok: true, message: 'Contacts ok' }),
        Calendar: () => ({ ok: true, message: 'Calendar ok' }),
        Mail: () => ({ ok: true, message: 'Mail ok' }),
        Messages: () => ({ ok: false, kind: 'tcc', message: 'Messages Automation denied' }),
        'System Events': () => ({ ok: true, message: 'System Events ok' })
      },
      fdaProbe: () => ({ status: 'readable', message: 'FDA ok' })
    })

    const text = lines.join('\n')
    expect(code).toBe(1)
    expect(text).toContain(`Probing node binary: ${execPath}`)
    expect(text).toContain('Contacts = granted')
    expect(text).toContain('Messages = missing')
    expect(text).toContain('[missing] Messages: Messages Automation denied')
    expect(text).toContain('INCOMPLETE')
    expect(text).not.toContain('WARN: Allow dialogs attach to process.execPath')
    expect(text).toContain(`Run this from Terminal.app (short-lived CLI / MacBook host — no always-on indexer). Click Allow for the printed process.execPath (${execPath}).`)
    expect(text).not.toContain('write-bridge / LaunchAgent')

    lines.length = 0
    const socket = path.join(process.env.HOME, '.apple-tools-mcp', 'writer.sock')
    await runPermissionsCommand({
      execPath,
      argv: [execPath, '/Users/example/.local/node/bin/apple-tools-mcp', 'permissions'],
      existsSync: (p) => p === socket,
      realpathSync: (p) => p,
      version: '2.0.10',
      stdout: (line) => lines.push(line),
      probes: { ...allGrantedProbes, Contacts: () => ({ ok: false, kind: 'tcc', message: 'Contacts denied' }) },
      fdaProbe: () => ({ status: 'skipped', message: 'no FDA paths' })
    })
    expect(lines.join('\n')).toContain('This Mac has a Mini write-bridge / LaunchAgent.')
  })
  it('is idempotent when every surface is already granted', async () => {
    const lines = []
    const execPath = '/Users/example/.nvm/versions/node/v22.21.1/bin/node'
    const code = await runPermissionsCommand({
      execPath,
      argv: [execPath, '/Users/example/.nvm/versions/node/v22.21.1/bin/apple-tools-mcp', 'permissions'],
      existsSync: () => false,
      realpathSync: (p) => p,
      version: '2.0.10',
      stdout: (line) => lines.push(line),
      probes: allGrantedProbes,
      fdaProbe: () => ({ status: 'skipped', message: 'no FDA paths' })
    })
    expect(code).toBe(0)
    expect(lines.join('\n')).toContain('Result: PASS')
    for (const surface of ['Contacts', 'Calendar', 'Mail', 'Messages', 'System Events']) {
      expect(lines.join('\n'), surface).toContain(`${surface} = granted`)
    }
    expect(lines.join('\n')).toContain('without another click')
  })

  it('prints a loud WARN when the invoked CLI node differs from execPath', async () => {
    const execPath = '/Users/example/.nvm/versions/node/v22.22.2/bin/node'
    const cli = '/Users/example/.nvm/versions/node/v22.21.1/bin/apple-tools-mcp'
    const sibling = '/Users/example/.nvm/versions/node/v22.21.1/bin/node'
    const lines = []
    await runPermissionsCommand({
      execPath,
      argv: [execPath, cli, 'permissions'],
      existsSync: (p) => p === sibling,
      realpathSync: (p) => p,
      readFileSync: () => '#!/usr/bin/env node\n',
      version: '2.0.10',
      stdout: (line) => lines.push(line),
      probes: allGrantedProbes,
      fdaProbe: () => ({ status: 'skipped', message: 'no FDA paths' })
    })
    const text = lines.join('\n')
    expect(text).toContain('WARN: Allow dialogs attach to process.execPath')
    expect(text).toContain(cli)
    expect(text).toContain(sibling)
    expect(text).toContain(execPath)
    expect(text).toContain('Allows attach HERE')
    expect(text).toContain(`${execPath} ${cli} permissions`)
    expect(text).toContain('$(which node) $(which apple-tools-mcp) permissions')
  })

  it('fails closed when System Events Automation is missing', async () => {
    const lines = []
    const execPath = '/Users/example/.nvm/versions/node/v22.21.1/bin/node'
    const code = await runPermissionsCommand({
      execPath,
      argv: [execPath, '/Users/example/.nvm/versions/node/v22.21.1/bin/apple-tools-mcp', 'permissions'],
      existsSync: () => false,
      realpathSync: (p) => p,
      version: '2.1.4',
      stdout: (line) => lines.push(line),
      probes: {
        ...allGrantedProbes,
        'System Events': () => ({ ok: false, kind: 'tcc', message: 'System Events Automation denied' })
      },
      fdaProbe: () => ({ status: 'skipped', message: 'no FDA paths' })
    })
    const text = lines.join('\n')
    expect(code).toBe(1)
    expect(text).toContain('System Events = missing')
    expect(text).toContain(SYSTEM_EVENTS_STICKY_DENY_GUIDANCE)
  })
})

describe('execPath vs invoked CLI mismatch', () => {
  const identity = (p) => p
  it('warns when argv[0], the node beside the CLI or its shebang is another node', () => {
    const execPath = '/nvm/v22.22.2/bin/node'
    const other = '/nvm/v22.21.1/bin/node'
    const cli = '/nvm/v22.21.1/bin/apple-tools-mcp'
    const rows = [
      { argv: [other, cli], existsSync: () => false, shebang: '#!/usr/bin/env node\n' },
      { argv: [execPath, cli], existsSync: (p) => p === other, shebang: '#!/usr/bin/env node\n' },
      { argv: [execPath, cli], existsSync: () => false, shebang: `#!${other}\n` }
    ]
    for (const { argv, existsSync, shebang } of rows) {
      const info = detectExecPathMismatch({ execPath, argv: [...argv, 'permissions'], existsSync, realpathSync: identity, readFileSync: () => shebang })
      expect(info.mismatch).toBe(true)
      const warn = formatExecPathMismatchWarn(info).join('\n')
      expect(warn).toContain(execPath)
      expect(warn).toContain(other)
    }
  })
  it('does not warn when argv[0], sibling node, and execPath resolve equal', () => {
    const execPath = '/nvm/v22.21.1/bin/node'
    const cli = '/nvm/v22.21.1/bin/apple-tools-mcp'
    const info = detectExecPathMismatch({
      execPath,
      argv: [execPath, cli, 'permissions'],
      existsSync: (p) => p === execPath,
      realpathSync: identity,
      readFileSync: () => '#!/usr/bin/env node\n'
    })
    expect(info.mismatch).toBe(false)
    expect(formatExecPathMismatchWarn(info)).toEqual([])
  })
})
