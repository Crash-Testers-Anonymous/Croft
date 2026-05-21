/**
 * Best-effort SSRF guard for action steps that fetch a streamer-supplied URL
 * (http.request today). Resolves the hostname and refuses
 * private/loopback/link-local/reserved ranges — including 169.254.169.254,
 * the cloud metadata endpoint every SSRF writeup targets first. Checked at
 * request time, not just when the action is saved, since DNS can rebind
 * between the two.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

function inCidr(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split('/');
  const bits = Number(bitsStr);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipToInt(ip) & mask) === (ipToInt(range) & mask);
}

// Loopback, current-network, carrier-grade NAT, link-local (covers the
// 169.254.169.254 cloud metadata endpoint), private RFC1918, benchmarking,
// multicast, and reserved ranges.
const PRIVATE_V4_RANGES = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '192.0.0.0/24',
  '198.18.0.0/15',
  '224.0.0.0/4',
  '240.0.0.0/4',
];

function isPrivateV4(ip: string): boolean {
  return PRIVATE_V4_RANGES.some((cidr) => inCidr(ip, cidr));
}

function isPrivateV6(ip: string): boolean {
  const lower = ip.toLowerCase();
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fe80:') || // link-local — includes the IPv6 metadata address
    lower.startsWith('fc') ||
    lower.startsWith('fd') || // unique local, fc00::/7
    lower.startsWith('::ffff:') // IPv4-mapped — fail closed rather than unwrap-and-recheck
  );
}

export async function assertPublicHttpUrl(rawUrl: string): Promise<void> {
  const url = new URL(rawUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`unsupported protocol "${url.protocol}"`);
  }
  const hostname = url.hostname;
  const literalVersion = isIP(hostname);
  const address = literalVersion ? hostname : (await lookup(hostname)).address;
  const version = literalVersion || isIP(address);
  const blocked = version === 6 ? isPrivateV6(address) : isPrivateV4(address);
  if (blocked) {
    throw new Error(`refusing to request private/internal address ${address}`);
  }
}
