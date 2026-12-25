// The user guides name every route of the admin API, every configuration key and every environment variable.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { splicedockConfigSchema } from '../../src/config/schema.js';

const read = (folder: string, wanted: RegExp): string => readdirSync(folder, { recursive: true, encoding: 'utf8' })
  .filter(file => wanted.test(file))
  .map(file => readFileSync(join(folder, file), 'utf8'))
  .join('\n');

const code = read('src', /\.ts$/);
const guides = read('docs', /^(?!adrs|superpowers).*\.(md|mjs)$/) + readFileSync('README.md', 'utf8');

const all = (text: string, pattern: RegExp): string[] => [...new Set([...text.matchAll(pattern)].map(m => m.slice(1).filter(Boolean).join(' ')))].sort();

function keysOf(schema: unknown, path: string): string[] {
  if (typeof schema !== 'object' || schema === null) return [];
  const { properties = {}, ...rest } = schema as { properties?: Record<string, unknown> };
  return [
    ...Object.entries(properties).flatMap(([key, value]) => [`${path}${key}`, ...keysOf(value, `${path}${key}.`)]),
    ...Object.values(rest).flatMap(value => keysOf(value, path)),
  ];
}

describe('what the guides cover', () => {
  it('lists each route of the admin API, and no other', () => {
    const typeArguments = String.raw`(?:<(?:[^<>()]|<[^<>]*>)*>)?`;
    const routes = all(code, new RegExp(String.raw`\.(get|post|put|patch|delete)\s*${typeArguments}\(\s*'(/api/[^']*)'`, 'g'))
      .map(route => route.replace(/^\w+/, method => method.toUpperCase()));
    expect(routes).toContain('PUT /api/v1/profiles/:name/manifest');
    expect(all(readFileSync('docs/web/admin-api-page.mjs', 'utf8'), /\['([A-Z]+ \/api\/[^']*)'/g)).toEqual(routes.sort());
  });

  it('names each configuration key', () => {
    const keys = [...new Set(keysOf(z.toJSONSchema(splicedockConfigSchema, { io: 'input', unrepresentable: 'any' }), ''))];
    expect(keys).toContain('server.consent.link_ttl_seconds');
    const missing = keys.filter(key => !new RegExp(`\\b${key.split('.').at(-1)}\\b`).test(guides));
    expect(missing).toEqual([
      'server.consent.strong_default_tools', // removed: the start names the key that replaced it
      'server.consent.min_human_latency_ms', // never had an effect: the log says so
      'server.vault.fail_closed_destructive', // only its default is accepted
      'server.vault.read_cache_seconds', // only its default is accepted
    ]);
  });

  it('has each environment variable in the table for operators', () => {
    const variables = all(code, /\benv(?:\.|\[')([A-Z][A-Z0-9_]+)|'((?:SPLICEDOCK|OTEL)_[A-Z0-9_]+)'/g);
    expect(variables).toContain('SPLICEDOCK_DRAIN_TIMEOUT_MS');
    const table = readFileSync('docs/web/self-hosting-page.mjs', 'utf8');
    expect(variables.filter(name => !new RegExp(`\\b${name}`).test(table))).toEqual(['GH_NO_EXTENSIONS', 'GH_TOKEN', 'HOME', 'PATH']); // for the CLI tools
  });
});
