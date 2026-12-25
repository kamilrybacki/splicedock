import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { registerAuditRoutes } from '../../../src/services/admin/adapters/fastify/routes/audit.js';
import { AuditBuffer } from '../../../src/services/audit/base.js';

describe('the live feed of the audit log', () => {
  it('sends each new entry, and does not keep a stopping gateway open', async () => {
    const buffer = new AuditBuffer();
    const app = Fastify();
    await app.register(async scope => registerAuditRoutes(scope, buffer));
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const response = await fetch(`${base}/api/v1/audit/stream`);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const reader = response.body!.getReader();

    const entry = { ts: 1, tool: 'gh', decision: 'deny' as const, rule: 'deny_args', argv_len: 2 };
    buffer.push(entry);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(`data: ${JSON.stringify(entry)}\n\n`);

    const cut = expect(reader.read()).rejects.toThrow('terminated');
    await app.close();
    await cut;
  });
});
