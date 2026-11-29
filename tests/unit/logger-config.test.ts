import { afterEach, describe, expect, it } from 'vitest';
import { logger, setLogFormat, setLogLevel, setLogSink, isLevel, isLogFormat } from '../../src/common/logger.js';

function capture(): string[] {
  const lines: string[] = [];
  setLogSink((l) => { lines.push(l); });
  return lines;
}

afterEach(() => {
  setLogLevel('info');
  setLogFormat('json');
  setLogSink(() => {});
});

describe('logger level and format', () => {
  it('defaults to info and drops debug', () => {
    const lines = capture();
    logger.debug('d');
    logger.info('i');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string).level).toBe('info');
  });

  it('level filtering is ordered', () => {
    const lines = capture();
    setLogLevel('warn');
    logger.info('i'); logger.warn('w'); logger.error('e');
    expect(lines.map((l) => JSON.parse(l).level)).toEqual(['warn', 'error']);
    setLogLevel('debug');
    logger.debug('d');
    expect(lines).toHaveLength(3);
  });

  it('json lines keep stable Loki-friendly keys', () => {
    const lines = capture();
    logger.info('tool call', { request_id: 'r1', tool: 'a__b', profile: 'p', duration_ms: 5, rule: 'x', decision: 'allow' });
    const o = JSON.parse(lines[0] as string);
    expect(Object.keys(o).slice(0, 3)).toEqual(['timestamp', 'level', 'message']);
    expect(o).toMatchObject({ request_id: 'r1', tool: 'a__b', profile: 'p', duration_ms: 5, rule: 'x', decision: 'allow' });
  });

  it('pretty format is a single human-readable line', () => {
    const lines = capture();
    setLogFormat('pretty');
    logger.warn('hello', { tool: 'a__b', duration_ms: 3 });
    expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\S+ WARN {2}hello tool="a__b" duration_ms=3\n$/);
    expect(() => JSON.parse(lines[0] as string)).toThrow();
  });

  it('type guards', () => {
    expect(isLevel('debug')).toBe(true);
    expect(isLevel('trace')).toBe(false);
    expect(isLevel('toString')).toBe(false);
    expect(isLogFormat('pretty')).toBe(true);
    expect(isLogFormat('xml')).toBe(false);
  });
});
