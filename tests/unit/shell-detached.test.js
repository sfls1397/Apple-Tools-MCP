
import { describe, it, expect, vi } from 'vitest'
import { spawnSync } from 'child_process'
import { safeSpawnDetached, safeOsascript } from '../../lib/shell.js'

vi.mock('child_process', async (importOriginal) => ({ ...(await importOriginal()), spawnSync: vi.fn() }))

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('safeSpawnDetached', () => {
  it('returns immediately and the child outlives the call', () => {
    const started = Date.now()
    const pid = safeSpawnDetached('/bin/sleep', ['5'])
    expect(Date.now() - started).toBeLessThan(1000)
    expect(pid).toBeGreaterThan(0)
    expect(alive(pid)).toBe(true)
    process.kill(pid, 'SIGTERM')
  })
})

describe('safeOsascript', () => {
  it('bounds the run and kills a hung osascript outright', () => {
    spawnSync.mockReturnValue({ status: 0, stdout: 'OK', stderr: '' })
    safeOsascript('return 1', { timeout: 25000 })
    expect(spawnSync).toHaveBeenCalledWith('osascript', ['-e', 'return 1'], expect.objectContaining({ timeout: 25000, killSignal: 'SIGKILL', shell: false }))
  })
})
