// The versioned custom-source definition (ADR 0018, "Definition").
// Parsing is strict: every object rejects unknown keys, the version is a literal, and the
// returned error strings are field paths plus fixed text — never a value taken from the input.

import { z } from 'zod';

export const API_VERSION = 'dockwatch.splicedock/v1';

export const SOURCE_CATEGORIES = ['static-dataset', 'api', 'feed'] as const;
export type SourceCategory = (typeof SOURCE_CATEGORIES)[number];

export const LABELS = ['ignore', 'informational', 'suspicious', 'malicious', 'unknown'] as const;
export type Label = (typeof LABELS)[number];

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SECRET_REF_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
// RFC 7230 token characters, the only ones valid in a header field name.
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1_000;
const SIXTEEN_MIB = 16 * 1024 * 1024;

function isHttpsUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

const signatureSchema = z.strictObject({
  algorithm: z.literal('ed25519'),
  url: z.string().max(2_048).refine(isHttpsUrl, 'url must be https without credentials'),
  keyId: z.string().min(1).max(120),
  publicKeyPem: z.string().min(1).max(4_096),
});

const fetchSchema = z
  .strictObject({
    url: z.string().max(2_048).refine(isHttpsUrl, 'url must be https without credentials'),
    secretRef: z.string().regex(SECRET_REF_RE).optional(),
    secretHeader: z.string().max(100).regex(HEADER_NAME_RE).default('Authorization'),
    signature: signatureSchema.optional(),
    intervalMs: z.number().int().min(60_000).max(SEVEN_DAYS_MS).default(3_600_000),
    maxAgeMs: z.number().int().default(86_400_000),
    timeoutMs: z.number().int().min(1_000).max(60_000).default(15_000),
    maxBytes: z.number().int().min(1).max(SIXTEEN_MIB).default(5 * 1024 * 1024),
    maxVanishFraction: z.number().min(0).max(1).optional(),
  });

const parserSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('json'), path: z.string().min(1).max(500).default('$') }),
  z.strictObject({ type: z.literal('jsonl') }),
  z.strictObject({ type: z.literal('csv'), delimiter: z.string().length(1).default(',') }),
  z.strictObject({ type: z.literal('text') }),
]);

const mappingSchema = z.strictObject({
  kind: z.enum(['host', 'package']),
  value: z.string().min(1).max(500),
  transform: z.enum(['none', 'lowercase', 'url-host']).default('none'),
  externalId: z.string().min(1).max(500).optional(),
  attributes: z
    .record(z.string(), z.string())
    .refine(a => Object.keys(a).length <= 8, 'at most 8 attributes')
    .optional(),
});

const classifySchema = z.strictObject({
  language: z.literal('ts'),
  source: z.string().max(20_000),
});

export const sourceDefinitionSchema = z
  .strictObject({
    apiVersion: z.literal(API_VERSION),
    id: z.string().regex(ID_RE),
    title: z.string().min(1).max(80),
    category: z.enum(SOURCE_CATEGORIES).optional(),
    fetch: fetchSchema,
    parser: parserSchema,
    mapping: mappingSchema.optional(),
    defaultLabel: z.enum(['informational', 'suspicious', 'malicious']).default('suspicious'),
    classify: classifySchema.optional(),
    process: classifySchema.optional(),
  })
  .superRefine((def, ctx) => {
    const maxAge = def.fetch?.maxAgeMs;
    const interval = def.fetch?.intervalMs;
    if (typeof maxAge === 'number' && typeof interval === 'number' && maxAge < interval) {
      ctx.addIssue({ code: 'custom', path: ['fetch', 'maxAgeMs'], message: 'maxAgeMs must be at least intervalMs' });
    }
    if (def.mapping === undefined && def.process === undefined) {
      ctx.addIssue({ code: 'custom', path: ['mapping'], message: 'mapping is required unless process is provided' });
    }
    if (def.classify !== undefined && def.process !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['process'], message: 'cannot combine process with classify' });
    }
  });

export type SourceDefinition = z.infer<typeof sourceDefinitionSchema>;
export type Parser = SourceDefinition['parser'];
export type Mapping = NonNullable<SourceDefinition['mapping']>;
export type Fetch = SourceDefinition['fetch'];
export type FetchSignature = NonNullable<Fetch['signature']>;

export type DefinitionParse = { readonly ok: true; readonly value: SourceDefinition } | { readonly ok: false; readonly errors: string[] };

/**
 * Fixed wording per issue code: zod's own messages can quote the received value or key
 * ("Unrecognized key: ..."), which must never leave the parser.
 */
function fixedMessage(code: string, fallback: string): string {
  switch (code) {
    case 'invalid_type':
      return 'invalid type';
    case 'invalid_value':
    case 'invalid_union':
    case 'invalid_key':
    case 'invalid_element':
      return 'invalid value';
    case 'invalid_format':
      return 'invalid format';
    case 'too_small':
      return 'too small';
    case 'too_big':
      return 'too large';
    case 'unrecognized_keys':
      return 'unknown key';
    default:
      return fallback;
  }
}

/** `custom:<id>`: the prefix guarantees a custom source can never collide with a built-in one. */
export function sourceId(def: SourceDefinition): string {
  return `custom:${def.id}`;
}

export function parseSourceDefinition(input: unknown): DefinitionParse {
  const parsed = sourceDefinitionSchema.safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data };
  const errors = parsed.error.issues.map(issue => {
    const where = issue.path.length > 0 ? issue.path.join('.') : 'definition';
    const message = issue.code === 'custom' ? issue.message : fixedMessage(issue.code, 'invalid value');
    return `${where}: ${message}`;
  });
  return { ok: false, errors };
}
