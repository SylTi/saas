import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { test } from '@japa/runner'
import { RequestFactory } from '@adonisjs/core/factories/http'
import type { HttpContext } from '@adonisjs/core/http'
import { AuditContext } from '#services/audit_context'

/**
 * Builds a context around a real framework request, whose factory trusts loopback
 * proxies only (same default as `defineConfig`).
 */
function createContext(
  remoteAddress: string,
  forwardedFor?: string,
  userAgent?: string
): HttpContext {
  const socket = new Socket()
  Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress })

  const req = new IncomingMessage(socket)
  if (forwardedFor !== undefined) {
    req.headers['x-forwarded-for'] = forwardedFor
  }
  if (userAgent !== undefined) {
    req.headers['user-agent'] = userAgent
  }

  const request = new RequestFactory().merge({ req }).create()
  return { request } as unknown as HttpContext
}

test.group('AuditContext client IP', () => {
  test('ignores X-Forwarded-For sent by an untrusted peer', ({ assert }) => {
    const audit = new AuditContext(createContext('203.0.113.7', '8.8.8.8'))

    assert.equal(audit.getActor().ip, '203.0.113.7')
    assert.equal(audit.createUserActor(1).ip, '203.0.113.7')
  })

  test('ignores an oversized X-Forwarded-For sent by an untrusted peer', ({ assert }) => {
    const audit = new AuditContext(createContext('203.0.113.7', '9'.repeat(100)))

    assert.equal(audit.createUserActor(1).ip, '203.0.113.7')
  })

  test('uses the address appended by a trusted proxy, not the one sent by the client', ({
    assert,
  }) => {
    const audit = new AuditContext(createContext('127.0.0.1', '8.8.8.8, 203.0.113.7'))

    assert.equal(audit.createUserActor(1).ip, '203.0.113.7')
  })

  test('drops a malformed address relayed by a trusted proxy', ({ assert }) => {
    const audit = new AuditContext(createContext('127.0.0.1', 'x'.repeat(100)))

    assert.isNull(audit.getActor().ip)
    assert.isNull(audit.createUserActor(1).ip)
  })

  test('strips an oversized IPv6 zone id relayed by a trusted proxy', ({ assert }) => {
    const audit = new AuditContext(createContext('127.0.0.1', `fe80::1%${'a'.repeat(100)}`))

    assert.equal(audit.getActor().ip, 'fe80:0:0:0::')
  })
})

test.group('AuditContext anonymous actor', () => {
  test('describes the client like the actor of a signed-in user', ({ assert }) => {
    const userAgent = 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0'
    const audit = new AuditContext(
      createContext('2001:db8:85a3:1:2:8a2e:370:7334', undefined, userAgent)
    )

    assert.deepEqual(audit.getActor(), {
      type: 'user',
      id: null,
      ip: '2001:db8:85a3:1::',
      userAgent: 'Firefox/Linux',
    })
    assert.deepEqual(audit.createUserActor(1), { ...audit.getActor(), id: 1 })
  })

  test('has no client details when the request gives none', ({ assert }) => {
    const audit = new AuditContext(createContext('not-an-address'))

    assert.deepEqual(audit.getActor(), { type: 'user', id: null, ip: null, userAgent: null })
  })
})
