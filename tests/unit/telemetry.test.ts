import { trace } from '@opentelemetry/api';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { parseOtlpHeaders, resolveOtlpSettings, startTracing, type OtlpConfig } from '../../src/telemetry.js';

const base: OtlpConfig = {
  enabled: true, endpoint: undefined, endpoint_env: 'EP', headers_env: 'HD', service_name: 'svc', sample_ratio: 0.5,
};

afterEach(() => { trace.disable(); });

describe('parseOtlpHeaders', () => {
  it('parses pairs, trims, keeps = in values, drops malformed', () => {
    expect(parseOtlpHeaders('a=1, b = x=y ,bad,=nokey,c=')).toEqual({ a: '1', b: 'x=y' });
    expect(parseOtlpHeaders(undefined)).toEqual({});
  });
});

describe('resolveOtlpSettings', () => {
  it('is undefined when disabled', () => {
    expect(resolveOtlpSettings({ ...base, enabled: false, endpoint: 'http://h:4318' }, {})).toBeUndefined();
  });
  it('is undefined without an endpoint', () => {
    expect(resolveOtlpSettings(base, {})).toBeUndefined();
  });
  it('env endpoint wins and /v1/traces is appended once', () => {
    const s = resolveOtlpSettings({ ...base, endpoint: 'http://cfg:4318' }, { EP: 'http://env:4318/', HD: 'Authorization=Bearer t' });
    expect(s).toEqual({ url: 'http://env:4318/v1/traces', headers: { Authorization: 'Bearer t' }, serviceName: 'svc', sampleRatio: 0.5 });
    expect(resolveOtlpSettings(base, { EP: 'http://env:4318/v1/traces' })?.url).toBe('http://env:4318/v1/traces');
  });
  it('falls back to the config endpoint', () => {
    expect(resolveOtlpSettings({ ...base, endpoint: 'http://cfg:4318' }, {})?.url).toBe('http://cfg:4318/v1/traces');
  });
});

describe('startTracing', () => {
  it('registers a real provider and stops cleanly', async () => {
    const received: string[] = [];
    const server = createServer((req, res) => { received.push(String(req.url)); req.resume(); req.on('end', () => { res.statusCode = 200; res.end('{}'); }); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const stop = startTracing({ url: `http://127.0.0.1:${port}/v1/traces`, headers: {}, serviceName: 'svc', sampleRatio: 1 });
    const span = trace.getTracer('t').startSpan('x');
    expect(span.isRecording()).toBe(true);
    span.end();
    await stop();
    expect(received).toContain('/v1/traces');
    await new Promise<void>((r) => server.close(() => r()));
    expect(trace.getTracer('t').startSpan('y').isRecording()).toBe(false);
  });
});
