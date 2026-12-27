import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Rows per table of the made-up database behind `splicedock demo`. */
const TABLES: Readonly<Record<string, number>> = { customers: 12_840, orders: 96_302, sessions: 48_211 };
/** Every request body here is a few short fields. */
const MAX_BODY = 4096;

export interface DemoDatabase {
  readonly url: string;
  close(): void;
}

type Fields = Readonly<Record<string, unknown>>;

const rows = (count: number): string => `${count.toLocaleString('en-US')} rows`;

async function readFields(request: IncomingMessage): Promise<Fields> {
  let text = '';
  for await (const chunk of request) {
    text += String(chunk);
    if (text.length > MAX_BODY) throw new Error('body too large');
  }
  const value: unknown = JSON.parse(text || '{}');
  return typeof value === 'object' && value !== null ? value as Fields : {};
}

function answer(tables: Record<string, number>, path: string, fields: Fields): { status: number; text: string } {
  if (path === '/tables') return { status: 200, text: Object.entries(tables).map(([name, count]) => `${name}: ${rows(count)}`).join('\n') };
  const table = String(fields['table']);
  const count = Object.hasOwn(tables, table) ? tables[table] : undefined;
  if (count === undefined) return { status: 404, text: `no table named ${table}` };
  if (path === '/delete-rows') {
    tables[table] = 0;
    return { status: 200, text: `deleted ${rows(count)} from ${table}` };
  }
  return { status: 404, text: 'unknown operation' };
}

async function respond(tables: Record<string, number>, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const reply = await readFields(request).then(
    fields => answer(tables, request.url ?? '', fields),
    () => ({ status: 400, text: 'invalid request' }),
  );
  response.writeHead(reply.status, { 'content-type': 'text/plain; charset=utf-8' }).end(reply.text);
}

/** A database that exists only in the memory of this process, reachable from this machine only. */
export async function startDemoDatabase(): Promise<DemoDatabase> {
  const tables = { ...TABLES };
  const server: Server = createServer((request, response) => { void respond(tables, request, response); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => { server.close(); server.closeAllConnections(); },
  };
}
