import { isIP } from 'node:net'
import { test } from '@japa/runner'
import { clientNetwork } from '#utils/client_network'

test.group('Client network', () => {
  test('{ip} gives {expected}')
    .with([
      { ip: '192.168.1.1', expected: '192.168.1.1' },
      { ip: '2001:0db8:85a3:0001:0002:8a2e:0370:7334', expected: '2001:db8:85a3:1::' },
      { ip: '2001:DB8:85A3:1:2:8A2E:370:7334', expected: '2001:db8:85a3:1::' },
      { ip: '2001:db8::1', expected: '2001:db8:0:0::' },
      { ip: '2001:db8::1:2:3', expected: '2001:db8:0:0::' },
      { ip: '2001:db8:1:2::', expected: '2001:db8:1:2::' },
      { ip: '1::4:5:6:7:8', expected: '1:0:0:4::' },
      { ip: '::2:3:4:5:6:7:8', expected: '0:2:3:4::' },
      { ip: '::1', expected: '0:0:0:0::' },
      { ip: 'fe80::1%eth0', expected: 'fe80:0:0:0::' },
      { ip: '::ffff:192.0.2.1', expected: '192.0.2.1' },
      { ip: '::ffff:c000:201', expected: '192.0.2.1' },
      { ip: '0:0:0:0:0:ffff:192.0.2.1', expected: '192.0.2.1' },
    ])
    .run(({ assert }, { ip, expected }) => {
      assert.equal(clientNetwork(ip), expected)
      assert.notEqual(isIP(expected), 0)
    })

  test('{$self} is not an address')
    .with(['', 'garbage', '999.1.1.1', '1:2:3', '2001:db8::1::', 'a:b:c:d:e:f:g:h', '[::1]'])
    .run(({ assert }, value) => {
      assert.isNull(clientNetwork(value))
    })

  test('a missing address has no network', ({ assert }) => {
    assert.isNull(clientNetwork(undefined))
    assert.isNull(clientNetwork(null))
  })
})
