import { describe, it, expect, vi } from 'vitest'
import { loadOrCreateHttpAuthToken, acceptedHttpAuthTokens, verifyAuthHeader } from '../../lib/httpAuth.js'

const fake = (digit) => String(digit).repeat(64)

describe('HTTP auth token', () => {
  it('takes APPLE_TOOLS_HTTP_TOKEN first, then the Keychain item, without writing either', () => {
    const keychain = vi.fn(() => Buffer.from('keychain-token\n'))
    const log = vi.fn()
    const load = (env) => loadOrCreateHttpAuthToken({ execFileSync: keychain, log, env })

    expect(load({ APPLE_TOOLS_HTTP_TOKEN: ` ${fake(3)}\n` })).toEqual({ token: fake(3), generated: false })
    expect(keychain).not.toHaveBeenCalled()
    expect(load({})).toEqual({ token: 'keychain-token', generated: false })
    expect(load({ APPLE_TOOLS_HTTP_TOKEN: '  ' })).toEqual({ token: 'keychain-token', generated: false })
    expect(keychain).toHaveBeenCalledTimes(2)
    expect(log).not.toHaveBeenCalled()
  })

  it('makes a new token when there is none or one is forced, and never logs it or puts it in argv', () => {
    const missing = () => { throw Object.assign(new Error('security: item not found'), { status: 44 }) }
    const cases = [
      { read: missing, forceNew: false },
      { read: () => Buffer.from('   \n'), forceNew: false },
      { read: () => Buffer.from('should-not-be-read'), forceNew: true }
    ]
    for (const { read, forceNew } of cases) {
      const keychain = vi.fn((_file, args) => args[0] === '-i' ? Buffer.from('') : read())
      const log = vi.fn()
      const result = loadOrCreateHttpAuthToken({
        execFileSync: keychain, log, env: {}, forceNew, randomBytes: () => Buffer.from(fake(1), 'hex')
      })
      expect(result).toEqual({ token: fake(1), generated: true })
      const writes = keychain.mock.calls.filter(([, , options]) => options?.input?.includes(fake(1)))
      expect(writes).toHaveLength(1)
      expect(JSON.stringify(keychain.mock.calls.map(([, args]) => args))).not.toContain(fake(1))
      expect(JSON.stringify(log.mock.calls)).not.toContain(fake(1))
    }
  })

  it('only a missing Keychain item (exit 44) makes a new token; a locked or failing Keychain is an error in bounded time', () => {
    for (const status of [44, 36, 51, 1, undefined]) {
      const commands = []
      let timeout
      const execFileSync = (_file, args, options) => {
        commands.push(args[0])
        if (args[0] !== 'find-generic-password') return Buffer.from('')
        timeout = options.timeout
        throw Object.assign(new Error('security failed FAKE_KEYCHAIN_TOKEN'), { status })
      }
      let outcome = ''
      try {
        outcome = String(loadOrCreateHttpAuthToken({ env: {}, execFileSync, log: () => {} }).generated)
      } catch (error) {
        outcome = String(error)
      }
      expect(commands).toEqual(status === 44 ? ['find-generic-password', '-i'] : ['find-generic-password'])
      expect(outcome).toMatch(status === 44 ? /^true$/ : /Keychain read failed/)
      expect(outcome).not.toContain('FAKE')
      expect(timeout).toBeGreaterThan(0)
    }
  })

  it('accepts only the matching bearer token', () => {
    const token = 'abc123def456'
    const rows = [
      [`Bearer ${token}`, true],
      [`bearer ${token}`, true],
      [undefined, false],
      [null, false],
      [123, false],
      ['', false],
      ['Bearer', false],
      [`Basic ${token}`, false],
      ['Bearer abc123def457', false],
      ['Bearer short', false],
      [`Bearer ${token}-extra-long-suffix`, false]
    ]
    for (const [header, ok] of rows) {
      expect(verifyAuthHeader(header, token), String(header)).toBe(ok)
    }
    expect(verifyAuthHeader(`Bearer ${token}`, '')).toBe(false)
    expect(verifyAuthHeader(`Bearer ${token}`, [])).toBe(false)
  })

  it('accepts the previous token only while APPLE_TOOLS_HTTP_TOKEN_PREVIOUS is set, next to the current one', () => {
    const env = { APPLE_TOOLS_HTTP_TOKEN: fake(4), APPLE_TOOLS_HTTP_TOKEN_PREVIOUS: fake(5) }
    expect(acceptedHttpAuthTokens(fake(4), env)).toEqual([fake(4), fake(5)])
    expect(acceptedHttpAuthTokens(fake(4), { APPLE_TOOLS_HTTP_TOKEN: fake(4) })).toEqual([fake(4)])
    expect(acceptedHttpAuthTokens(fake(4), { APPLE_TOOLS_HTTP_TOKEN: fake(4), APPLE_TOOLS_HTTP_TOKEN_PREVIOUS: fake(4) })).toEqual([fake(4)])
    expect(acceptedHttpAuthTokens(fake(4), { APPLE_TOOLS_HTTP_TOKEN_PREVIOUS: fake(5) })).toEqual([fake(4)])
    const accepted = acceptedHttpAuthTokens(fake(4), env)
    expect(verifyAuthHeader(`Bearer ${fake(4)}`, accepted)).toBe(true)
    expect(verifyAuthHeader(`Bearer ${fake(5)}`, accepted)).toBe(true)
    expect(verifyAuthHeader(`Bearer ${fake(6)}`, accepted)).toBe(false)
    expect(verifyAuthHeader(`Bearer ${fake(5)}`, [fake(4)])).toBe(false)
  })
})
