// The script evaluated in every QuickJS processor sandbox before the processor (ADR 0018).
// QuickJS implements ECMAScript only; the prelude adds a small, pure-JS standard library:
// - sandbox-prelude-url.ts:  URL, URLSearchParams;
// - sandbox-prelude-text.ts: console (no-op), atob, btoa, TextEncoder, TextDecoder (UTF-8);
// - sandbox-prelude-dw.ts:   dw.str, dw.list, dw.refang, dw.isIP, dw.host, dw.pkg.
// Each part runs inside the sandbox (no host callback), within its memory and time limits.
// The order matters: `dw.host` uses the URL shim. The editor's type declarations for these
// names are in sandbox-declarations.ts, kept apart so the editor bundle carries no prelude.

import { PRELUDE_DW } from './sandbox-prelude-dw.js';
import { PRELUDE_TEXT } from './sandbox-prelude-text.js';
import { PRELUDE_URL } from './sandbox-prelude-url.js';

export const SANDBOX_PRELUDE = [PRELUDE_URL, PRELUDE_TEXT, PRELUDE_DW].join('\n');
