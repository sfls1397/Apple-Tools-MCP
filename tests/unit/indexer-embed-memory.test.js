import { describe, it, expect, vi } from 'vitest'

const model = vi.hoisted(() => ({ loads: [], calls: [] }))

vi.mock('@huggingface/transformers', () => ({
  pipeline: async (task, name, options) => {
    model.loads.push(options)
    return async (texts) => {
      model.calls.push(texts.length)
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
})
