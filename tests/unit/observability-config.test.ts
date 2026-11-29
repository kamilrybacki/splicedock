import { describe, expect, it } from 'vitest';
import { logFormatFromEnv, logLevelFromEnv } from '../../src/env-config.js';
import { splicedockConfigSchema } from '../../src/config/schema.js';

describe('log env helpers', () => {
  it('parses valid values case-insensitively', () => {
    expect(logLevelFromEnv({ SPLICEDOCK_LOG_LEVEL: ' DEBUG ' })).toBe('debug');
    expect(logFormatFromEnv({ SPLICEDOCK_LOG_FORMAT: 'Pretty' })).toBe('pretty');
  });
  it('returns undefined for unset or invalid', () => {
    expect(logLevelFromEnv({})).toBeUndefined();
    expect(logLevelFromEnv({ SPLICEDOCK_LOG_LEVEL: 'loud' })).toBeUndefined();
    expect(logFormatFromEnv({ SPLICEDOCK_LOG_FORMAT: '' })).toBeUndefined();
  });
});

describe('observability schema block', () => {
  it('defaults when the block is absent', () => {
    const o = splicedockConfigSchema.parse({}).observability;
    expect(o.logging).toEqual({ level: 'info', format: 'json' });
    expect(o.otlp.enabled).toBe(false);
    expect(o.otlp.endpoint_env).toBe('OTEL_EXPORTER_OTLP_ENDPOINT');
    expect(o.otlp.headers_env).toBe('OTEL_EXPORTER_OTLP_HEADERS');
    expect(o.otlp.service_name).toBe('splicedock');
    expect(o.otlp.sample_ratio).toBe(1);
  });
  it('accepts overrides', () => {
    const o = splicedockConfigSchema.parse({ observability: { logging: { level: 'debug', format: 'pretty' }, otlp: { enabled: true, endpoint: 'http://otel.example.internal:4318', sample_ratio: 0.1 } } }).observability;
    expect(o.logging.level).toBe('debug');
    expect(o.otlp.endpoint).toBe('http://otel.example.internal:4318');
    expect(o.otlp.sample_ratio).toBe(0.1);
  });
  it('rejects bad values', () => {
    for (const bad of [
      { logging: { level: 'trace' } },
      { logging: { format: 'xml' } },
      { otlp: { sample_ratio: 2 } },
      { otlp: { endpoint: 'not a url' } },
    ]) {
      expect(() => splicedockConfigSchema.parse({ observability: bad })).toThrow();
    }
  });
});
