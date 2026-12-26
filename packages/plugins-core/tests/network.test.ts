import { isIP } from 'node:net'
import { describe, expect, it } from 'vitest'
import { clientIpKey, clientNetwork } from '../src/network/index.js'

describe('clientNetwork', () => {
  it.each([
    ['192.168.1.1', '192.168.1.1'],
    ['2001:0db8:85a3:0001:0002:8a2e:0370:7334', '2001:db8:85a3:1::'],
    ['2001:DB8:85A3:1:2:8A2E:370:7334', '2001:db8:85a3:1::'],
    ['2001:db8::1', '2001:db8:0:0::'],
    ['2001:db8::1:2:3', '2001:db8:0:0::'],
    ['2001:db8:1:2::', '2001:db8:1:2::'],
    ['1::4:5:6:7:8', '1:0:0:4::'],
    ['::2:3:4:5:6:7:8', '0:2:3:4::'],
    ['::1', '0:0:0:0::'],
    ['fe80::1%eth0', 'fe80:0:0:0::'],
    ['::ffff:192.0.2.1', '192.0.2.1'],
    ['::ffff:c000:201', '192.0.2.1'],
    ['0:0:0:0:0:ffff:192.0.2.1', '192.0.2.1'],
  ])('%s gives %s', (ip, expected) => {
    expect(clientNetwork(ip)).toBe(expected)
    expect(isIP(expected)).not.toBe(0)
  })

  it.each(['', 'garbage', '999.1.1.1', '1:2:3', '2001:db8::1::', 'a:b:c:d:e:f:g:h', '[::1]'])(
    '%j is not an address',
    (value) => {
      expect(clientNetwork(value)).toBeNull()
    }
  )

  it('gives a missing address no network', () => {
    expect(clientNetwork(undefined)).toBeNull()
    expect(clientNetwork(null)).toBeNull()
  })
})

describe('clientIpKey', () => {
  it('keeps an IPv4 address', () => {
    expect(clientIpKey('203.0.113.7')).toBe('203.0.113.7')
  })

  it('counts an IPv4-mapped address as its IPv4 address', () => {
    expect(clientIpKey('::ffff:203.0.113.7')).toBe('203.0.113.7')
    expect(clientIpKey('::ffff:cb00:7107')).toBe('203.0.113.7')
  })

  it('gives every address of an IPv6 /64 the same key', () => {
    const key = clientIpKey('2001:db8:1:2::1')

    expect(key).toBe('2001:db8:1:2::/64')
    expect(clientIpKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(key)
    expect(clientIpKey('2001:0DB8:0001:0002:0:0:0:9')).toBe(key)
    expect(clientIpKey('2001:db8:1:2::1%eth0')).toBe(key)
  })

  it('separates two IPv6 networks', () => {
    expect(clientIpKey('2001:db8:1:2::1')).not.toBe(clientIpKey('2001:db8:1:3::1'))
    expect(clientIpKey('2001:db8::1')).toBe('2001:db8:0:0::/64')
  })

  it('gives malformed or missing addresses one shared key', () => {
    expect(clientIpKey(undefined)).toBe('unknown')
    expect(clientIpKey('not-an-ip')).toBe('unknown')
    expect(clientIpKey('x'.repeat(500))).toBe('unknown')
  })
})
