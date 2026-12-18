// Assets for the Dockwatch → Sources code editor. All of them need an admin session.
//
// - /admin/sources-editor.js: the CodeMirror editor bundle (esbuild, built once).
// - /admin/sources-ts-worker.js: the opt-in TypeScript worker bundle.
// - /admin/sources-ts/typescript.js: the TypeScript compiler from node_modules, served
//   gzip-compressed. Fetched only after the user confirms the download in the editor.
// - /admin/sources-ts/libs.json: the ES2020 lib declarations the worker type checks
//   against, collected by following `/// <reference lib>` from lib.es2020.d.ts.
// Paths are fixed: nothing here reads a file named by the request.

import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireSession, type SessionCtx } from '../session.js';

const gzipAsync = promisify(gzip);
const EXT = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
const ROOT_LIB = 'es2020';
const LIB_NAME = /^[a-z0-9.]+$/;
const LIB_REF = /^\/\/\/\s*<reference\s+lib="([^"]+)"\s*\/>/gm;
const MAX_LIBS = 64;
const CACHE = 'private, max-age=86400';

interface Asset { readonly body: Buffer; readonly gzipped: Buffer }

function bundle(entry: string): Promise<string> {
  return build({
    entryPoints: [fileURLToPath(new URL(`./editor/${entry}.${EXT}`, import.meta.url))],
    bundle: true, write: false, platform: 'browser', format: 'iife', minify: true, target: 'es2020',
  }).then(result => result.outputFiles[0]!.text);
}

function typescriptLibDir(): string {
  return dirname(createRequire(import.meta.url).resolve('typescript/lib/typescript.js'));
}

/** The lib files reachable from lib.es2020.d.ts, keyed by file name. */
export async function collectLibs(libDir: string, root = ROOT_LIB): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const queue = [root];
  while (queue.length > 0 && Object.keys(out).length < MAX_LIBS) {
    const name = queue.shift()!;
    const file = `lib.${name}.d.ts`;
    if (!LIB_NAME.test(name) || file in out) continue;
    const text = await readFile(join(libDir, file), 'utf8');
    out[file] = text;
    for (const match of text.matchAll(LIB_REF)) {
      const ref = match[1]!.toLowerCase();
      if (LIB_NAME.test(ref) && !(`lib.${ref}.d.ts` in out)) queue.push(ref);
    }
  }
  return out;
}

async function asset(body: Buffer): Promise<Asset> {
  return { body, gzipped: await gzipAsync(body, { level: 9 }) };
}

function cached<T>(load: () => Promise<T>): () => Promise<T> {
  let value: Promise<T> | undefined;
  return () => {
    value ??= load().catch((error: unknown) => { value = undefined; throw error; });
    return value;
  };
}

function send(req: FastifyRequest, reply: FastifyReply, type: string, data: Asset, cache = true): FastifyReply {
  const accepts = String(req.headers['accept-encoding'] ?? '');
  reply.type(type).header('vary', 'accept-encoding');
  if (cache) reply.header('cache-control', CACHE);
  if (/\bgzip\b/.test(accepts)) return reply.header('content-encoding', 'gzip').send(data.gzipped);
  return reply.send(data.body);
}

export function registerSourcesEditorRoutes(app: FastifyInstance, authCtx: SessionCtx): void {
  // The bundles change with every release, so they are not cached by the browser.
  const editor = cached(async () => asset(Buffer.from(await bundle('main'))));
  const worker = cached(async () => asset(Buffer.from(await bundle('ts-worker'))));
  const compiler = cached(async () => asset(await readFile(join(typescriptLibDir(), 'typescript.js'))));
  const libs = cached(async () => asset(Buffer.from(JSON.stringify(await collectLibs(typescriptLibDir())))));

  app.get('/admin/sources-editor.js', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    return send(req, reply, 'application/javascript', await editor(), false);
  });
  app.get('/admin/sources-ts-worker.js', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    return send(req, reply, 'application/javascript', await worker(), false);
  });
  app.get('/admin/sources-ts/typescript.js', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    return send(req, reply, 'application/javascript', await compiler());
  });
  app.get('/admin/sources-ts/libs.json', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    return send(req, reply, 'application/json', await libs());
  });
}
