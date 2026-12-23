import { describe, expect, it, vi } from 'vitest'
import { createHttpRequestHandler } from '../../lib/httpTransport.js'
import { verifyAuthHeader } from '../../lib/httpAuth.js'

const token = 'test-token'

function request(req) {
  const handler = createHttpRequestHandler({
    token,
    verifyAuthHeader,
    createServer: vi.fn(),
    StreamableHTTPServerTransport: class {},
    packageVersion: '3.0.0',
    log: vi.fn()
  })
  const response = {
    headersSent: false,
    writeHead(status, headers) {
      this.status = status
      this.headers = headers
      this.headersSent = true
      return this
    },
    end(body) {
      this.body = body
      return this
    },
    on: vi.fn()
  }
  handler(req, response)
  return response
}

describe('HTTP transport request handler', () => {
  it('needs a bearer token and survives a malformed Host header or request target', () => {
    const anonymous = request({ url: '/health', headers: {} })
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers['WWW-Authenticate']).toBe('Bearer')

    const badHost = request({ url: '/health', headers: { host: '[', authorization: `Bearer ${token}` } })
    expect(badHost.status).toBe(200)
    expect(JSON.parse(badHost.body)).toEqual({ ok: true, version: '3.0.0' })

    expect(request({ url: 'http://[', headers: { authorization: `Bearer ${token}` } }).status).toBe(400)
  })
})
