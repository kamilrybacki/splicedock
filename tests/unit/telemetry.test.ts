import { trace } from '@opentelemetry/api';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { setLogSink } from '../../src/common/logger.js';
import { parseOtlpHeaders, ReportingTraceExporter, resolveOtlpSettings, startTracing, type OtlpConfig } from '../../src/telemetry.js';

const base: OtlpConfig = {
  enabled: true, endpoint: undefined, endpoint_env: 'EP', headers_env: 'HD', service_name: 'svc', sample_ratio: 0.5,
};

afterEach(() => { trace.disable(); setLogSink(() => {}); });

function captureLog(): Record<string, unknown>[] {
  const lines: Record<string, unknown>[] = [];
  setLogSink(line => { lines.push(JSON.parse(line) as Record<string, unknown>); });
  return lines;
}

describe('parseOtlpHeaders', () => {
  it('parses pairs, trims, keeps = in values, drops malformed', () => {
    expect(parseOtlpHeaders('a=1, b = x=y ,bad,=nokey,c=')).toEqual({ a: '1', b: 'x=y' });
    expect(parseOtlpHeaders(undefined)).toEqual({});
  });
  it('decodes percent-encoded values and keeps a lone percent sign', () => {
    expect(parseOtlpHeaders('Authorization=Basic%20abc%3D%3D,x=50%')).toEqual({ Authorization: 'Basic abc==', x: '50%' });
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
  it.each(['collector:4318', 'otel.example.internal', 'ftp://h/', 'http://bad host'])('stays off with the unusable endpoint %s and says so', endpoint => {
    const log = captureLog();
    expect(resolveOtlpSettings(base, { EP: endpoint })).toBeUndefined();
    expect(log).toMatchObject([{ level: 'warn', message: 'the endpoint for traces is no http:// or https:// address; tracing stays off', endpoint_env: 'EP' }]);
    expect(JSON.stringify(log)).not.toContain(endpoint);
  });
  it('says when a part of the headers is no key=value, without quoting it', () => {
    const log = captureLog();
    expect(resolveOtlpSettings(base, { EP: 'http://h:4318', HD: 'a=1,hidden-part' })?.headers).toEqual({ a: '1' });
    expect(log).toMatchObject([{ level: 'warn', headers_env: 'HD' }]);
    expect(JSON.stringify(log)).not.toContain('hidden-part');
    expect(resolveOtlpSettings(base, { EP: 'http://h:4318', HD: 'a=1, b=2,' })?.headers).toEqual({ a: '1', b: '2' });
    expect(log).toHaveLength(1);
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

describe('ReportingTraceExporter', () => {
  it('logs once when the collector refuses traces and once when it takes them again', async () => {
    const answers = [401, 401, 200, 200, 403];
    const server = createServer((req, res) => { req.resume(); res.statusCode = answers.shift() ?? 200; res.end('{}'); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as { port: number };
    const log = captureLog();
    const exporter = new ReportingTraceExporter({ url: `http://127.0.0.1:${port}/v1/traces` });
    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1) codes.push(await new Promise<number>(resolve => { exporter.export([], result => { resolve(result.code); }); }));
    await exporter.shutdown();
    await new Promise<void>((r) => server.close(() => r()));
    expect(codes).toEqual([1, 1, 0, 0, 1]);
    expect(log.map(l => [l.level, l.message, l.error])).toEqual([
      ['warn', 'traces do not reach the collector', 'Unauthorized'],
      ['info', 'traces reach the collector again', undefined],
      ['warn', 'traces do not reach the collector', 'Forbidden'],
    ]);
  });

  it('keeps a user name and password in the address out of the log', async () => {
    const log = captureLog();
    await startTracing({ url: 'http://robot:hidden@127.0.0.1:9/v1/traces', headers: {}, serviceName: 'svc', sampleRatio: 1 })();
    expect(log).toMatchObject([{ message: 'OTLP trace export enabled', url: 'http://127.0.0.1:9/v1/traces' }]);
  });
});
