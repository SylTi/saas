import { isIP } from 'node:net'

/**
 * Expand an IPv6 address into its 8 groups, in canonical lowercase hex.
 */
function expandIpv6(address: string): string[] {
  // The URL parser gives the canonical compressed form, embedded IPv4 included
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1)
  const [head, tail] = canonical.split('::').map((part) => (part === '' ? [] : part.split(':')))

  if (tail === undefined) {
    return head
  }
  const zeros = Array.from({ length: 8 - head.length - tail.length }, () => '0')
  return [...head, ...zeros, ...tail]
}

/**
 * The network of a client: an IPv4 address as is, or the /64 prefix of an IPv6 address
 * ("2001:db8:0:0::"). An IPv4-mapped address counts as its IPv4 address.
 *
 * @returns null when the value is not an IP address
 */
export function clientNetwork(ip: string | null | undefined): string | null {
  const address = ip?.split('%')[0] ?? ''
  const version = isIP(address)

  if (version === 0) {
    return null
  }
  if (version === 4) {
    return address
  }

  const groups = expandIpv6(address)
  if (groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    return groups
      .slice(6)
      .map((group) => Number.parseInt(group, 16))
      .flatMap((value) => [value >> 8, value & 0xff])
      .join('.')
  }
  return `${groups.slice(0, 4).join(':')}::`
}

/**
 * The key of a client address in a per-client limit: its network with the prefix length
 * ("2001:db8:0:0::/64"), or "unknown" when the value is not an IP address. An IPv6 client
 * usually controls a whole /64, so every address of it shares one key.
 */
export function clientIpKey(ip: string | null | undefined): string {
  const network = clientNetwork(ip)
  if (network === null) {
    return 'unknown'
  }
  return network.includes(':') ? `${network}/64` : network
}
