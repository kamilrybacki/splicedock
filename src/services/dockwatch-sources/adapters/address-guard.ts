// Decides whether an IP literal is safe for the SSRF-guarded fetcher to reach.
// Fails closed: anything that is not a parseable IPv4/IPv6 address is blocked.

import { isIP } from 'node:net';

const OCTETS = 4;
const BYTES = 16;

function parseIPv4(ip: string): readonly number[] | null {
  const parts = ip.split('.');
  if (parts.length !== OCTETS) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    out.push(value);
  }
  return out;
}

function parseGroup(group: string): number | null {
  if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
  return parseInt(group, 16);
}

function parseIPv6(ip: string): readonly number[] | null {
  let text = ip;
  // An embedded dotted-quad (::ffff:1.2.3.4, 64:ff9b::1.2.3.4) becomes two hex groups.
  if (text.includes('.')) {
    const colon = text.lastIndexOf(':');
    if (colon < 0) return null;
    const v4 = parseIPv4(text.slice(colon + 1));
    if (v4 === null) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    text = `${text.slice(0, colon + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] === '' ? [] : halves[0].split(':');
  const tail = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : [];
  const groups: number[] = [];
  for (const group of head) {
    const value = parseGroup(group);
    if (value === null) return null;
    groups.push(value);
  }
  if (halves.length === 2) {
    const zeros = BYTES / 2 - head.length - tail.length;
    if (zeros < 1) return null;
    for (let i = 0; i < zeros; i += 1) groups.push(0);
  }
  for (const group of tail) {
    const value = parseGroup(group);
    if (value === null) return null;
    groups.push(value);
  }
  if (groups.length !== BYTES / 2) return null;
  const bytes: number[] = [];
  for (const group of groups) bytes.push((group >> 8) & 0xff, group & 0xff);
  return bytes;
}

function isBlockedIPv4(octets: readonly number[]): boolean {
  const [a, b, c] = octets;
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

const zeroRange = (bytes: readonly number[], from: number, to: number): boolean => {
  for (let i = from; i < to; i += 1) if (bytes[i] !== 0) return false;
  return true;
};
const zeroPrefix = (bytes: readonly number[], length: number): boolean => zeroRange(bytes, 0, length);

function isBlockedIPv6(bytes: readonly number[]): boolean {
  // IPv4-mapped ::ffff:a.b.c.d
  if (zeroPrefix(bytes, 10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isBlockedIPv4(bytes.slice(12, BYTES));
  }
  // IPv4-compatible ::a.b.c.d, which also covers :: and ::1
  if (zeroPrefix(bytes, 12)) return isBlockedIPv4(bytes.slice(12, BYTES));
  // NAT64 64:ff9b::/96: the prefix is 00 64 ff 9b, then eight zero bytes, then the IPv4.
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zeroRange(bytes, 4, 12)) {
    return isBlockedIPv4(bytes.slice(12, BYTES));
  }
  if ((bytes[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true; // fe80::/10 link local
  if (bytes[0] === 0xff) return true; // ff00::/8 multicast
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true; // 2001:db8::/32
  return false;
}

/** True when the address is private, loopback, link-local, multicast or otherwise non-public. */
export function isBlockedAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const octets = parseIPv4(ip);
    return octets === null ? true : isBlockedIPv4(octets);
  }
  if (version === 6) {
    const bytes = parseIPv6(ip);
    return bytes === null ? true : isBlockedIPv6(bytes);
  }
  return true;
}
