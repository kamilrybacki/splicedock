// One parsed row -> one indicator candidate. Anything unusable is dropped (null), so a bad
// feed never reaches the snapshot as a malformed indicator.

import type { Mapping } from './definition.js';
import { readPath } from './path.js';

export interface MappedRecord {
  readonly kind: 'host' | 'package';
  readonly value: string;
  readonly externalId?: string;
  readonly attributes: Readonly<Record<string, string>>;
}

const HOST_RE = /^[a-z0-9_.-]+$/;
const BLOCKED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Hostname or IPv4, lowercased and stripped of a trailing dot; null when unusable. */
export function normalizeHost(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/\.+$/, '');
  if (host === '' || /[/:\s]/.test(host)) return null;
  let ascii: string;
  try {
    ascii = new URL(`http://${host}/`).hostname;
  } catch {
    return null;
  }
  return HOST_RE.test(ascii) && ascii.includes('.') ? ascii : null;
}

/** `ecosystem:name` or `ecosystem:name@version`, ecosystem lowercased. */
export function normalizePackage(raw: string): string | null {
  const trimmed = raw.trim();
  const colon = trimmed.indexOf(':');
  if (colon <= 0) return null;
  const ecosystemRaw = trimmed.slice(0, colon);
  const restRaw = trimmed.slice(colon + 1);
  if (/\s/.test(ecosystemRaw) || /\s/.test(restRaw)) return null;
  const ecosystem = ecosystemRaw.toLowerCase();
  const rest = restRaw;
  if (ecosystem === '' || rest === '') return null;
  const at = rest.lastIndexOf('@');
  if (at > 0) {
    const name = rest.slice(0, at);
    const version = rest.slice(at + 1);
    if (name === '' || version === '') return null;
  }
  return `${ecosystem}:${rest}`;
}

function hostFromUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  for (const candidate of [trimmed, `http://${trimmed}`]) {
    try {
      const url = new URL(candidate);
      if (url.hostname !== '') return url.hostname;
    } catch {
      // Try the next shape.
    }
  }
  return null;
}

function applyTransform(raw: string, transform: Mapping['transform']): string | null {
  switch (transform) {
    case 'none':
      return raw;
    case 'lowercase':
      return raw.toLowerCase();
    case 'url-host':
      return hostFromUrl(raw);
  }
}

function readExternalId(mapping: Mapping, row: unknown): string | undefined {
  if (mapping.externalId === undefined) return undefined;
  const value = readPath(row, mapping.externalId);
  return typeof value === 'string' ? value : undefined;
}

function readAttributes(mapping: Mapping, row: unknown): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const [key, path] of Object.entries(mapping.attributes ?? {})) {
    if (BLOCKED_KEYS.has(key)) continue;
    const value = readPath(row, path);
    if (typeof value !== 'string') continue;
    attributes[key] = value.slice(0, 200);
  }
  return attributes;
}

export function mapRow(mapping: Mapping, row: unknown): MappedRecord | null {
  const raw = readPath(row, mapping.value);
  if (typeof raw !== 'string') return null;
  const transformed = applyTransform(raw, mapping.transform);
  if (transformed === null) return null;
  const value = mapping.kind === 'host' ? normalizeHost(transformed) : normalizePackage(transformed);
  if (value === null) return null;
  const externalId = readExternalId(mapping, row);
  const attributes = readAttributes(mapping, row);
  return externalId === undefined
    ? { kind: mapping.kind, value, attributes }
    : { kind: mapping.kind, value, externalId, attributes };
}
