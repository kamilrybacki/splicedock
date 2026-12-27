import { PACKAGE_VERSION } from './version.js';

const USAGE = `usage: splicedock               start the gateway
       splicedock demo          try it with made-up data, no configuration needed
       splicedock db            move an SQLite database to PostgreSQL
       splicedock --version

The gateway reads its configuration from the file in SPLICEDOCK_CONFIG
(/etc/splicedock/splicedock.yaml when it is not set). All variables:
https://docs.splicedock.dev/self-hosting.html#environment`;

/** What the command prints instead of starting the gateway. Undefined without arguments. */
export function answerTo(argument: string | undefined): { readonly text: string; readonly code: number } | undefined {
  if (argument === undefined) return undefined;
  if (['--version', '-v'].includes(argument)) return { text: PACKAGE_VERSION, code: 0 };
  if (['--help', '-h'].includes(argument)) return { text: USAGE, code: 0 };
  return { text: `unknown argument: ${argument}\n${USAGE}`, code: 2 };
}
