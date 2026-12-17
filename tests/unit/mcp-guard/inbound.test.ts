import { describe, expect, it } from 'vitest';
import { inspectResult } from '../../../src/services/mcp-guard/inbound.js';

const limits = { maxBytes: 100 };

describe('inbound result inspection', () => {
  it('passes small text and image results', () => {
    expect(inspectResult({ content: [{ type: 'text', text: 'hi' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] }, limits)).toEqual({ ok: true });
  });
  it('blocks results over the byte budget', () => {
    expect(inspectResult({ content: [{ type: 'text', text: 'x'.repeat(500) }] }, limits)).toEqual({ ok: false, reason: 'result-too-large' });
  });
  it('blocks unsupported content types', () => {
    expect(inspectResult({ content: [{ type: 'weird', foo: 1 }] }, limits)).toEqual({ ok: false, reason: 'unsupported-content' });
  });
  it('blocks a malformed result shape', () => {
    expect(inspectResult({ content: 'nope' }, limits)).toEqual({ ok: false, reason: 'unsupported-content' });
    expect(inspectResult(null, limits)).toEqual({ ok: false, reason: 'unsupported-content' });
  });
  it('counts multi-byte text by bytes', () => {
    expect(inspectResult({ content: [{ type: 'text', text: 'ł'.repeat(60) }] }, limits)).toMatchObject({ ok: false, reason: 'result-too-large' });
  });
  it('counts structuredContent toward the byte budget', () => {
    expect(inspectResult({ content: [], structuredContent: { x: 'x'.repeat(500) } }, limits)).toEqual({ ok: false, reason: 'result-too-large' });
  });
});
