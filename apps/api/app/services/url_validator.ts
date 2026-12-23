/**
 * URL Validator Service
 *
 * Provides SSRF protection by validating URLs before making external requests.
 * Blocks internal IPs, localhost, and other dangerous destinations.
 *
 * SECURITY NOTES:
 *
 * 1. This validator should be called at request time, not just at config save time.
 *    Both OIDC and SAML providers call this during discovery/validation.
 *
 * 2. TOCTOU (Time-of-Check-Time-of-Use) Limitation:
 *    There is a theoretical window between DNS validation and the actual HTTP
 *    request where an attacker controlling DNS could return a different IP.
 *    Full mitigation would require pinning resolved IPs in HTTP clients.
 *    Current mitigations:
 *    - Validation happens immediately before requests (minimal window)
 *    - Node.js DNS cache provides some protection (default 60s TTL)
 *    - HTTPS certificate validation provides additional verification
 *
 * 3. Hostname normalization strips trailing dots to prevent 'localhost.' bypass.
 */

import { URL } from 'node:url'
import dns from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import logger from '@adonisjs/core/services/logger'

/**
 * IPv4 ranges that should be blocked to prevent SSRF attacks
 */
const BLOCKED_IPV4_SUBNETS: ReadonlyArray<[network: string, prefix: number]> = [
  ['0.0.0.0', 8], // Current network
  ['10.0.0.0', 8], // Private Class A
  ['100.64.0.0', 10], // Carrier-grade NAT (includes Alibaba metadata 100.100.100.200)
  ['127.0.0.0', 8], // Loopback
  ['168.63.129.16', 32], // Azure platform endpoint
  ['169.254.0.0', 16], // Link-local (includes cloud metadata 169.254.169.254)
  ['172.16.0.0', 12], // Private Class B
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // Documentation (TEST-NET-1)
  ['192.168.0.0', 16], // Private Class C
  ['198.18.0.0', 15], // Benchmarking
  ['198.51.100.0', 24], // Documentation (TEST-NET-2)
  ['203.0.113.0', 24], // Documentation (TEST-NET-3)
  ['224.0.0.0', 4], // Multicast
  ['240.0.0.0', 4], // Reserved and broadcast
]

/**
 * IPv6 ranges that should be blocked to prevent SSRF attacks
 */
const BLOCKED_IPV6_SUBNETS: ReadonlyArray<[network: string, prefix: number]> = [
  ['::', 96], // Unspecified, loopback and IPv4-compatible
  ['::ffff:0:0:0', 96], // IPv4-translated
  ['64:ff9b:1::', 48], // Local-use NAT64
  ['100::', 64], // Discard-only
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // Documentation
  ['2002::', 16], // 6to4
  ['fc00::', 7], // Unique local
  ['fe80::', 10], // Link-local
  ['fec0::', 10], // Site-local (deprecated)
  ['ff00::', 8], // Multicast
]

/**
 * BlockList matches IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) against the IPv4 rules.
 * NAT64 (64:ff9b::/96) is checked per embedded IPv4 range instead of being blocked
 * entirely, because DNS64 networks return it for ordinary public hosts.
 */
function buildBlockedAddresses(): BlockList {
  const blockList = new BlockList()

  for (const [network, prefix] of BLOCKED_IPV4_SUBNETS) {
    blockList.addSubnet(network, prefix, 'ipv4')
    blockList.addSubnet(`64:ff9b::${network}`, 96 + prefix, 'ipv6')
  }

  for (const [network, prefix] of BLOCKED_IPV6_SUBNETS) {
    blockList.addSubnet(network, prefix, 'ipv6')
  }

  return blockList
}

const BLOCKED_ADDRESSES = buildBlockedAddresses()

/**
 * Hostnames that should be blocked
 * Note: Trailing dots are stripped before checking, so 'localhost' also blocks 'localhost.'
 */
const BLOCKED_HOSTNAMES = [
  'localhost',
  'localhost.localdomain',
  'ip6-localhost', // Common /etc/hosts entry
  'ip6-loopback', // Common /etc/hosts entry
  '*.local',
  '*.localhost', // Subdomain of localhost (RFC 6761)
  'metadata.google.internal', // GCP metadata
  '169.254.169.254', // AWS/Azure metadata IP
]

/**
 * Check if an IP address is in a blocked range
 */
export function isBlockedIp(ip: string): boolean {
  return BLOCKED_ADDRESSES.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4')
}

/**
 * Normalize hostname for validation
 * - Converts to lowercase
 * - Removes trailing dot (FQDN form, e.g., 'localhost.' -> 'localhost')
 */
function normalizeHostname(hostname: string): string {
  let normalized = hostname.toLowerCase()
  // Remove trailing dot (FQDN notation) - prevents 'localhost.' bypass
  if (normalized.endsWith('.')) {
    normalized = normalized.slice(0, -1)
  }
  return normalized
}

/**
 * Check if a hostname is in the blocked list
 */
function isBlockedHostname(hostname: string): boolean {
  const normalizedHostname = normalizeHostname(hostname)

  for (const blocked of BLOCKED_HOSTNAMES) {
    if (blocked.startsWith('*.')) {
      // Wildcard match
      const suffix = blocked.slice(1) // Remove the *
      if (normalizedHostname.endsWith(suffix)) {
        return true
      }
    } else if (normalizedHostname === blocked) {
      return true
    }
  }

  return false
}

/**
 * Validate that a URL is safe for external requests
 *
 * Checks:
 * 1. Protocol is HTTPS
 * 2. Hostname is not on blocklist
 * 3. Hostname doesn't resolve to blocked IP ranges
 *
 * @throws Error if URL is not safe
 */
export async function validateExternalUrl(url: string): Promise<void> {
  let parsed: URL

  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`Invalid URL format: ${url}`)
  }

  // Require HTTPS
  if (parsed.protocol !== 'https:') {
    throw new Error(`URL must use HTTPS protocol, got: ${parsed.protocol}`)
  }

  const hostname = parsed.hostname

  // Check hostname blocklist
  if (isBlockedHostname(hostname)) {
    throw new Error(`URL hostname is blocked: ${hostname}`)
  }

  // Strip brackets from IPv6 addresses (URL class includes them)
  const cleanHostname =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname

  // Check if hostname is an IP address
  if (isIP(cleanHostname)) {
    if (isBlockedIp(cleanHostname)) {
      throw new Error(`URL IP address is in a blocked range: ${cleanHostname}`)
    }
    return // IP is allowed
  }

  // Resolve DNS and check all returned IPs
  try {
    const addresses: string[] = []

    try {
      const ipv4 = await dns.resolve4(hostname)
      addresses.push(...ipv4)
    } catch {
      // IPv4 resolution failed, continue
    }

    try {
      const ipv6 = await dns.resolve6(hostname)
      addresses.push(...ipv6)
    } catch {
      // IPv6 resolution failed, continue
    }

    if (addresses.length === 0) {
      throw new Error(`URL hostname cannot be resolved: ${hostname}`)
    }

    for (const addr of addresses) {
      if (isBlockedIp(addr)) {
        logger.warn({ hostname, ip: addr }, 'SSRF protection: URL hostname resolves to blocked IP')
        throw new Error(`URL hostname resolves to blocked IP range: ${hostname} -> ${addr}`)
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('blocked')) {
      throw error
    }
    throw new Error(`Failed to validate URL hostname: ${hostname}`)
  }
}

/**
 * Validate an issuer URL for OIDC
 * Same as validateExternalUrl but with better error context
 */
export async function validateOidcIssuerUrl(issuerUrl: string): Promise<void> {
  try {
    await validateExternalUrl(issuerUrl)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    throw new Error(`Invalid OIDC issuer URL: ${message}`)
  }
}

/**
 * Validate SSO URL for SAML
 * Same as validateExternalUrl but with better error context
 */
export async function validateSamlSsoUrl(ssoUrl: string): Promise<void> {
  try {
    await validateExternalUrl(ssoUrl)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    throw new Error(`Invalid SAML SSO URL: ${message}`)
  }
}
