import dns from 'node:dns/promises'
import { test } from '@japa/runner'
import sinon from 'sinon'
import { validateExternalUrl } from '#services/url_validator'

test.group('url_validator', () => {
  test('blocks IPv4-mapped IPv6 loopback in canonical hex form', async ({ assert }) => {
    try {
      await validateExternalUrl('https://[::ffff:7f00:1]')
      assert.fail('Expected URL to be blocked')
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      assert.include(message, 'blocked range')
    }
  })

  test('blocks IPv4-mapped IPv6 private addresses in canonical hex form', async ({ assert }) => {
    try {
      await validateExternalUrl('https://[::ffff:a00:1]')
      assert.fail('Expected URL to be blocked')
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      assert.include(message, 'blocked range')
    }
  })

  test('allows IPv4-mapped IPv6 public addresses', async ({ assert }) => {
    await assert.doesNotReject(() => validateExternalUrl('https://[::ffff:808:808]'))
  })
})

const BLOCKED_HOSTS: Array<{ form: string; host: string }> = [
  { form: 'IPv4 loopback', host: '127.0.0.1' },
  { form: 'IPv4 loopback, decimal', host: '2130706433' },
  { form: 'IPv4 loopback, octal', host: '0177.0.0.1' },
  { form: 'IPv4 loopback, hex', host: '0x7f000001' },
  { form: 'IPv4 loopback, short', host: '127.1' },
  { form: 'IPv4 loopback, trailing dot', host: '127.0.0.1.' },
  { form: 'IPv4 unspecified', host: '0.0.0.0' },
  { form: 'IPv4 private 10/8', host: '10.255.255.255' },
  { form: 'IPv4 private 172.16/12', host: '172.31.255.255' },
  { form: 'IPv4 private 192.168/16', host: '192.168.1.1' },
  { form: 'IPv4 link-local', host: '169.254.1.1' },
  { form: 'CGNAT, first address', host: '100.64.0.0' },
  { form: 'CGNAT, last address', host: '100.127.255.255' },
  { form: 'cloud metadata, decimal', host: '2852039166' },
  { form: 'Alibaba metadata', host: '100.100.100.200' },
  { form: 'Azure platform endpoint', host: '168.63.129.16' },
  { form: 'AWS metadata over IPv6', host: '[fd00:ec2::254]' },
  { form: 'IETF protocol assignments', host: '192.0.0.192' },
  { form: 'TEST-NET-1', host: '192.0.2.1' },
  { form: 'benchmarking', host: '198.19.0.1' },
  { form: 'TEST-NET-2', host: '198.51.100.1' },
  { form: 'TEST-NET-3', host: '203.0.113.1' },
  { form: 'IPv4 multicast above 224/8', host: '239.255.255.250' },
  { form: 'IPv4 reserved above 240/8', host: '250.1.2.3' },
  { form: 'IPv4 broadcast', host: '255.255.255.255' },
  { form: 'IPv6 unspecified', host: '[::]' },
  { form: 'IPv6 loopback', host: '[::1]' },
  { form: 'IPv6 loopback, expanded', host: '[0:0:0:0:0:0:0:1]' },
  { form: 'IPv4-mapped, dotted', host: '[::ffff:127.0.0.1]' },
  { form: 'IPv4-mapped metadata', host: '[::ffff:a9fe:a9fe]' },
  { form: 'IPv4-compatible', host: '[::7f00:1]' },
  { form: 'IPv4-translated', host: '[::ffff:0:7f00:1]' },
  { form: 'NAT64 loopback', host: '[64:ff9b::7f00:1]' },
  { form: 'NAT64 private', host: '[64:ff9b::10.0.0.1]' },
  { form: 'local-use NAT64', host: '[64:ff9b:1::a00:1]' },
  { form: '6to4', host: '[2002:7f00:1::]' },
  { form: '6to4 relay', host: '192.88.99.1' },
  { form: 'IPv6 dummy prefix', host: '[100:0:0:1::1]' },
  { form: 'Teredo', host: '[2001::1]' },
  { form: 'IPv6 benchmarking', host: '[2001:2::1]' },
  { form: 'ORCHID', host: '[2001:10::1]' },
  { form: 'ORCHIDv2', host: '[2001:20::1]' },
  { form: 'IPv6 documentation 3fff::/20', host: '[3fff::1]' },
  { form: 'segment routing', host: '[5f00::1]' },
  { form: 'IPv6 discard-only', host: '[100::1]' },
  { form: 'IPv6 documentation', host: '[2001:db8::1]' },
  { form: 'IPv6 unique local fc00', host: '[fc00::1]' },
  { form: 'IPv6 unique local fc01', host: '[fc01::1]' },
  { form: 'IPv6 unique local fdff', host: '[fdff::1]' },
  { form: 'IPv6 link-local fe80', host: '[fe80::1]' },
  { form: 'IPv6 link-local febf', host: '[febf::1]' },
  { form: 'IPv6 site-local', host: '[fec0::1]' },
  { form: 'IPv6 multicast', host: '[ff02::1]' },
]

const ALLOWED_HOSTS = [
  '8.8.8.8',
  '1.1.1.1',
  '100.63.255.255',
  '100.128.0.0',
  '172.15.255.255',
  '172.32.0.0',
  '223.255.255.255',
  '[2606:4700:4700::1111]',
  '[2001:200::1]',
  '[2001:4860:4860::8888]',
  '[64:ff9b::808:808]',
]

test.group('url_validator address forms', () => {
  test('blocks {form}')
    .with(BLOCKED_HOSTS)
    .run(async ({ assert }, { host }) => {
      await assert.rejects(
        () => validateExternalUrl(`https://${host}/`),
        /is blocked|blocked range/
      )
    })

  test('allows public address {$self}')
    .with(ALLOWED_HOSTS)
    .run(async ({ assert }, host) => {
      await assert.doesNotReject(() => validateExternalUrl(`https://${host}/`))
    })
})

test.group('url_validator resolved addresses', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('blocks a hostname when any resolved address is internal', async ({ assert }) => {
    sandbox.stub(dns, 'resolve4').resolves(['8.8.8.8'])
    sandbox.stub(dns, 'resolve6').resolves(['64:ff9b::a00:1'])

    await assert.rejects(
      () => validateExternalUrl('https://files.example.com/'),
      /resolves to blocked IP range/
    )
  })

  test('allows a hostname that resolves to public addresses only', async ({ assert }) => {
    sandbox.stub(dns, 'resolve4').resolves(['8.8.8.8'])
    sandbox.stub(dns, 'resolve6').resolves(['2606:4700:4700::1111'])

    await assert.doesNotReject(() => validateExternalUrl('https://files.example.com/'))
  })
})
