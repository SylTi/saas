import type { LookupAddress } from 'node:dns'
import dns from 'node:dns/promises'
import { once } from 'node:events'
import { createServer, type RequestListener, type Server } from 'node:http'
import {
  createServer as createTcpServer,
  Socket,
  type AddressInfo,
  type LookupFunction,
} from 'node:net'
import { test } from '@japa/runner'
import sinon from 'sinon'
import app from '@adonisjs/core/services/app'
import {
  OutboundRequestError,
  type OutboundRequestErrorCode,
  type PluginHttpRequestOptions,
} from '@saas/plugins-core'
import { assertOutboundUrlAllowed, sendOutboundRequest } from '#services/outbound_http_client'

const PUBLIC_IPV4 = '8.8.8.8'
const PUBLIC_IPV6 = '2606:4700:4700::1111'

async function failure(work: Promise<unknown>): Promise<OutboundRequestError> {
  try {
    await work
  } catch (error) {
    if (error instanceof OutboundRequestError) return error
    throw error
  }
  throw new Error('Expected the request to fail')
}

async function rejectsWith(code: OutboundRequestErrorCode, work: Promise<unknown>): Promise<void> {
  const error = await failure(work)
  if (error.code !== code) {
    throw new Error(`Expected ${code}, got ${error.code}: ${error.message}`)
  }
}

test.group('outbound HTTP client', (group) => {
  const sandbox = sinon.createSandbox()
  let server: Server | undefined

  group.each.teardown(() => {
    sandbox.restore()
    server?.closeAllConnections()
    server?.close()
    server = undefined
  })

  async function listen(handler: RequestListener): Promise<string> {
    server = createServer(handler).listen(0, '127.0.0.1')
    await once(server, 'listening')
    return `http://127.0.0.1:${port()}`
  }

  function port(): number {
    return (server!.address() as AddressInfo).port
  }

  function stubDns(ipv4: string[], ipv6: string[] = []): sinon.SinonStub {
    sandbox.stub(dns, 'resolve6').resolves(ipv6)
    return sandbox.stub(dns, 'resolve4').resolves(ipv4)
  }

  /**
   * Record the addresses each new socket is given to connect to, then send it to the test
   * server instead of the internet.
   */
  function captureConnections(): string[] {
    const targets: string[] = []
    const connect = Socket.prototype.connect as (...args: unknown[]) => Socket
    sandbox.stub(Socket.prototype, 'connect').callsFake(function (this: Socket, ...args) {
      const [options] = args.flat() as unknown as [{ lookup: LookupFunction }]
      const lookup = options.lookup
      options.lookup = (host, lookupOptions, callback) =>
        lookup(host, { ...lookupOptions, all: true }, (_error, addresses) => {
          targets.push(...(addresses as LookupAddress[]).map(({ address }) => address))
          callback(null, [{ address: '127.0.0.1', family: 4 }])
        })
      return connect.apply(this, args)
    })
    return targets
  }

  test('connects to the checked addresses and asks the resolver once', async ({ assert }) => {
    await listen((request, response) => response.end(request.headers.host))
    const resolve4 = stubDns([PUBLIC_IPV4], [PUBLIC_IPV6])
    // A rebinding name: the second answer is internal
    resolve4.onSecondCall().resolves(['127.0.0.1'])
    const systemLookup = sandbox.spy(dns, 'lookup')
    const targets = captureConnections()

    const host = `hooks.example.com:${port()}`
    const response = await sendOutboundRequest(`http://${host}/in`)

    assert.deepEqual(targets, [PUBLIC_IPV4, PUBLIC_IPV6])
    assert.isTrue(resolve4.calledOnce)
    assert.isFalse(systemLookup.called)
    assert.equal(response.status, 200)
    assert.equal(response.body, host)
  })

  test('a failed attempt only falls back to another checked address', async ({ assert }) => {
    await listen((_request, response) => response.end('ok'))
    const attempts: string[] = []
    const emit = Socket.prototype.emit as (...args: unknown[]) => boolean
    sandbox.stub(Socket.prototype, 'emit').callsFake(function (this: Socket, ...args: unknown[]) {
      if (args[0] === 'connectionAttempt') attempts.push(String(args[1]))
      return emit.apply(this, args)
    })

    // Resolves to 127.0.0.1, then ::1, where nothing listens
    const response = await sendOutboundRequest(`http://localhost:${port()}/`)
    const url = `http://localhost:${port()}/`
    server!.closeAllConnections()
    server!.close()
    await rejectsWith('E_OUTBOUND_NETWORK', sendOutboundRequest(url))

    assert.equal(response.body, 'ok')
    assert.deepEqual(attempts, ['127.0.0.1', '127.0.0.1', '::1'])
  })

  test('refuses a name when any address is internal, without naming it', async ({ assert }) => {
    stubDns([PUBLIC_IPV4, '10.1.2.3'])
    const targets = captureConnections()

    const error = await failure(sendOutboundRequest('https://hooks.example.com/'))

    assert.equal(error.code, 'E_OUTBOUND_REFUSED')
    assert.notInclude(error.message, '10.1.2.3')
    assert.lengthOf(targets, 0)
  })

  test('refuses {$self}')
    .with([
      'not a url',
      'ftp://example.com/',
      'file:///etc/passwd',
      'https://user:secret@example.com/',
      'https://127.0.0.1/',
      'https://localhost/',
      'http://2130706434/',
      'http://0x7f.1.1.1/',
      'http://0.0.0.0/',
      'http://10.0.0.1/',
      'http://192.168.0.1/',
      'http://100.64.0.1/',
      'http://169.254.169.254/latest/meta-data',
      'http://224.0.0.1/',
      'http://[::]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[fd00::1]/',
      'http://[fe80::1]/',
      'http://8.8.8.8:22/',
      'http://8.8.8.8:25/',
      'https://8.8.8.8:587/',
      'http://localhost:6379/',
    ])
    .run(async (_context, url) => {
      await rejectsWith('E_OUTBOUND_REFUSED', sendOutboundRequest(url))
      await rejectsWith('E_OUTBOUND_REFUSED', assertOutboundUrlAllowed(url))
    })

  test('refuses {$self} in production only')
    .with(['http://localhost/', 'http://127.0.0.1/', 'http://[::1]/'])
    .run(async (_context, url) => {
      await assertOutboundUrlAllowed(url)
      sandbox.stub(app, 'inProduction').get(() => true)
      await rejectsWith('E_OUTBOUND_REFUSED', assertOutboundUrlAllowed(url))
    })

  test('allows a public address and a name that resolves to one', async () => {
    stubDns([PUBLIC_IPV4])
    await assertOutboundUrlAllowed(`https://${PUBLIC_IPV4}/`)
    await assertOutboundUrlAllowed('https://hooks.example.com/')
  })

  test('reports a name without address as a network failure', async () => {
    stubDns([])
    await rejectsWith('E_OUTBOUND_NETWORK', assertOutboundUrlAllowed('https://gone.example.com/'))
  })

  test('sends the method, headers and body, but not the reserved headers', async ({ assert }) => {
    const base = await listen(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const { method, headers } = request
      response.setHeader('x-reply', 'yes')
      response.statusCode = 201
      response.end(JSON.stringify({ method, headers, body: Buffer.concat(chunks).toString() }))
    })

    const response = await sendOutboundRequest(base, {
      method: 'POST',
      headers: { 'X-Signature': 'abc', 'Host': 'internal', 'Transfer-Encoding': 'chunked' },
      body: 'héllo',
    })

    const received = JSON.parse(response.body)
    assert.equal(response.status, 201)
    assert.isTrue(response.ok)
    assert.equal(response.headers['x-reply'], 'yes')
    assert.equal(received.method, 'POST')
    assert.equal(received.body, 'héllo')
    assert.equal(received.headers['x-signature'], 'abc')
    assert.equal(received.headers['host'], new URL(base).host)
    assert.equal(received.headers['content-length'], '6')
    assert.notProperty(received.headers, 'transfer-encoding')
  })

  /** Send a request and return the exact bytes a server receives. */
  async function rawRequest(options: PluginHttpRequestOptions): Promise<string> {
    const received: Buffer[] = []
    const tcpServer = createTcpServer((socket) => {
      socket.on('error', () => {})
      socket.on('data', (chunk) => {
        received.push(chunk)
        // Leave time for bytes sent after the headers
        setTimeout(() => socket.end('HTTP/1.1 204 No Content\r\n\r\n'), 50)
      })
    }).listen(0, '127.0.0.1')
    try {
      await once(tcpServer, 'listening')
      await sendOutboundRequest(
        `http://127.0.0.1:${(tcpServer.address() as AddressInfo).port}/`,
        options
      )
    } finally {
      tcpServer.close()
    }
    return Buffer.concat(received).toString()
  }

  function framing(raw: string): string[] {
    const [head] = raw.split('\r\n\r\n')
    return head
      .toLowerCase()
      .split('\r\n')
      .filter((line) => /^(content-length|transfer-encoding)/.test(line))
  }

  test('frames the body of a {$self} by its length in bytes')
    .with(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const)
    .run(async ({ assert }, method) => {
      const headers = { 'Content-Length': '1', 'Transfer-Encoding': 'chunked' }
      for (const body of ['héllo €', new TextEncoder().encode('héllo €')]) {
        const raw = await rawRequest({ method, headers, body })

        assert.isTrue(raw.startsWith(`${method} / HTTP/1.1\r\n`))
        assert.isTrue(raw.endsWith('\r\n\r\nhéllo €'))
        assert.deepEqual(framing(raw), ['content-length: 10'])
      }
    })

  test('announces no body when a {$self} has none')
    .with(['GET', 'DELETE', 'POST'] as const)
    .run(async ({ assert }, method) => {
      const raw = await rawRequest({ method, headers: { 'Content-Length': '5' } })

      assert.isTrue(raw.endsWith('\r\n\r\n'))
      assert.includeMembers(['content-length: 0'], framing(raw))
    })

  test('refuses an invalid header', async () => {
    await rejectsWith(
      'E_OUTBOUND_REFUSED',
      sendOutboundRequest('http://localhost/', { headers: { 'x-a': 'b\r\nx-c: d' } })
    )
  })

  test('returns a redirect to an internal address without following it', async ({ assert }) => {
    const paths: Array<string | undefined> = []
    await listen((request, response) => {
      paths.push(request.url)
      response.writeHead(302, { location: `http://127.0.0.1:${port()}/internal` }).end()
    })
    stubDns([PUBLIC_IPV4])
    const targets = captureConnections()

    const response = await sendOutboundRequest(`http://hooks.example.com:${port()}/start`)

    assert.equal(response.status, 302)
    assert.isFalse(response.ok)
    assert.equal(response.headers.location, `http://127.0.0.1:${port()}/internal`)
    assert.deepEqual(paths, ['/start'])
    assert.deepEqual(targets, [PUBLIC_IPV4])
  })

  test('times out while waiting for the {$self}')
    .with(['headers', 'body'])
    .run(async (_context, stage) => {
      const base = await listen((_request, response) => {
        if (stage === 'body') response.write('partial')
      })
      await rejectsWith('E_OUTBOUND_TIMEOUT', sendOutboundRequest(base, { timeoutMs: 100 }))
    })

  test('times out while the name is being resolved', async () => {
    sandbox.stub(dns, 'resolve4').returns(new Promise(() => {}) as never)
    // The timeout does not keep the process alive by itself
    const keepAlive = setTimeout(() => {}, 1000)
    await rejectsWith(
      'E_OUTBOUND_TIMEOUT',
      sendOutboundRequest('https://slow.example.com/', { timeoutMs: 50 })
    )
    clearTimeout(keepAlive)
  })

  test('gives up a name server that does not answer after 5 seconds')
    .with(['resolve4', 'resolve6'] as const)
    .run(async ({ assert }, silent) => {
      stubDns([PUBLIC_IPV4], [PUBLIC_IPV6])
      const resolver = dns[silent] as unknown as sinon.SinonStub
      resolver.returns(new Promise(() => {}))
      const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const url = 'https://slow.example.com/'
      let settled = 0
      const failures = Promise.all(
        [assertOutboundUrlAllowed(url), sendOutboundRequest(url)].map(async (work) => {
          await rejectsWith('E_OUTBOUND_NETWORK', work)
          settled++
        })
      )

      try {
        await clock.tickAsync(4999)
        assert.equal(settled, 0)
        await clock.tickAsync(1)
        await failures
      } finally {
        // The runner clears its own timer right after the test
        clock.restore()
      }
    })

  test('stops reading a body at the limit', async ({ assert }) => {
    // Never ends: only the limit can stop the read
    const base = await listen((_request, response) => response.write('x'.repeat(5000)))

    const response = await sendOutboundRequest(base, { maxResponseBytes: 1000 })

    assert.equal(response.status, 200)
    assert.isTrue(response.truncated)
    assert.lengthOf(response.body, 1000)
  })

  test('returns a body of exactly the limit whole', async ({ assert }) => {
    const base = await listen((_request, response) => response.end('x'.repeat(1000)))

    const response = await sendOutboundRequest(base, { maxResponseBytes: 1000 })

    assert.isFalse(response.truncated)
    assert.lengthOf(response.body, 1000)
  })

  test('reports a failed connection as a network failure', async () => {
    const base = await listen((request) => request.socket.destroy())
    await rejectsWith('E_OUTBOUND_NETWORK', sendOutboundRequest(base))
  })
})
