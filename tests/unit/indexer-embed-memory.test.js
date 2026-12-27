import { describe, it, expect, vi } from 'vitest'

const model = vi.hoisted(() => ({ loads: [], calls: [], hang: null, onHang: null, failLoad: false, hangLoad: false, loadDelayMs: 0 }))

vi.mock('@huggingface/transformers', () => ({
  pipeline: async (task, name, options) => {
    model.loads.push(options)
    if (model.failLoad) throw new Error('fixture load failure')
    if (model.hangLoad) return new Promise(() => {})
    if (model.loadDelayMs) await new Promise(resolve => setTimeout(resolve, model.loadDelayMs))
    return async (input) => {
      const texts = Array.isArray(input) ? input : [input]
      model.calls.push(texts.length)
      if (texts.includes(model.hang)) {
        model.onHang?.()
        return new Promise(() => {})
      }
      const data = new Float32Array(texts.length * 384)
      texts.forEach((text, i) => { data[i * 384] = Number(text) })
      return { data }
    }
  }
}))

describe('embedBatch memory limits', () => {
  it('sends a full index batch to the model in small calls and keeps text order', async () => {
    const { embedBatch } = await import('../../indexer.js')
    const texts = Array.from({ length: 64 }, (_, i) => String(i))

    const vectors = await embedBatch(texts)

    expect(Math.max(...model.calls)).toBeLessThanOrEqual(8)
    expect(vectors.map((vector) => vector[0])).toEqual(texts.map(Number))
    expect(vectors.every((vector) => vector.length === 384)).toBe(true)
    expect(model.loads).toEqual([{ session_options: { enableMemPattern: false } }])
  })

  it('omits a timed-out item while keeping its neighbours in order', async () => {
    const { embedBatch } = await import('../../indexer.js')
    const hung = new Promise(resolve => { model.onHang = resolve })
    model.hang = '2'
    vi.useFakeTimers()
    try {
      const result = embedBatch(['1', '2', '3'])
      await hung
      await vi.advanceTimersByTimeAsync(40000)
      expect((await result).map(vector => vector?.[0] ?? null)).toEqual([1, null, 3])
    } finally {
      vi.useRealTimers()
      model.onHang = null
      model.hang = null
    }
  })

  it('waits for a slow first model load instead of failing the pass', async () => {
    vi.resetModules()
    const { embedBatch } = await import('../../indexer.js')
    const startingLoads = model.loads.length
    model.loadDelayMs = 120000
    vi.useFakeTimers()
    try {
      const result = embedBatch(['1', '2'])
      await vi.waitFor(() => expect(model.loads).toHaveLength(startingLoads + 1))
      await vi.advanceTimersByTimeAsync(120000)
      expect((await result).map(vector => vector?.[0] ?? null)).toEqual([1, 2])
    } finally {
      vi.useRealTimers()
      model.loadDelayMs = 0
    }
  })

  it('starts a new model load after one never settles', async () => {
    vi.resetModules()
    const { embedBatch } = await import('../../indexer.js')
    const startingLoads = model.loads.length
    model.hangLoad = true
    vi.useFakeTimers()
    try {
      const first = embedBatch(['1'])
      await vi.waitFor(() => expect(model.loads).toHaveLength(startingLoads + 1))
      await vi.advanceTimersByTimeAsync(10 * 60000)
      expect(await first).toEqual([null])

      model.hangLoad = false
      await vi.advanceTimersByTimeAsync(60000)
      expect((await embedBatch(['2']))[0][0]).toBe(2)
    } finally {
      vi.useRealTimers()
      model.hangLoad = false
    }
  })

  it('shares a model load failure across batches and tries again after the cooldown', async () => {
    vi.resetModules()
    const { embedBatch } = await import('../../indexer.js')
    const startingLoads = model.loads.length
    const startedAt = Date.now()
    const now = vi.spyOn(Date, 'now').mockReturnValue(startedAt)
    model.failLoad = true
    try {
      expect(await embedBatch(['1'])).toEqual([null])
      expect(await embedBatch(['2'])).toEqual([null])
      expect(model.loads).toHaveLength(startingLoads + 1)

      model.failLoad = false
      now.mockReturnValue(startedAt + 60000)
      expect((await embedBatch(['2']))[0][0]).toBe(2)
      expect(model.loads).toHaveLength(startingLoads + 2)
    } finally {
      model.failLoad = false
      now.mockRestore()
    }
  })
})
