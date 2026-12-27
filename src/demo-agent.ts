import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const WAIT_SECONDS = 60;
const TABLE = 'sessions';
const DELETE_CALL = `db__delete_rows ${TABLE}`;
const APPROVAL_ID = /"approval_id":"([^"]+)"/;

/** One line of the report, with the outcomes below each other. */
const line = (mark: string, call: string, outcome: string, detail?: string): string =>
  `  ${mark} ${call.padEnd(27)}${outcome}${detail === undefined ? '' : `\n      ${detail}`}`;

export type Say = (line: string) => void;

interface Answer {
  readonly text: string;
  readonly failed: boolean;
}

type Call = (name: string, args: Record<string, unknown>) => Promise<Answer>;

async function connect(url: string, token: string): Promise<{ call: Call; close: () => Promise<void> }> {
  const client = new Client({ name: 'splicedock-demo-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return {
    call: async (name, args) => {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: (WAIT_SECONDS + 30) * 1000 });
      const content = Array.isArray(result.content) ? result.content as { type: string; text?: string }[] : [];
      return { text: content.map(part => part.text ?? '').join('').trim(), failed: result.isError === true };
    },
    close: async () => { await client.close(); },
  };
}

/** Waits for the decision of a person. Anything but `pending` ends the wait. */
async function decisionOn(id: string, call: Call): Promise<string> {
  for (;;) {
    const { text, failed } = await call('approvals__wait', { id, timeout_s: WAIT_SECONDS });
    if (failed) throw new Error(text);
    const { status } = JSON.parse(text) as { status: string };
    if (status !== 'pending') return status;
  }
}

/** Asks to delete rows until a person has said yes or no; a request that ran out of time is made again. */
async function deleteRows(call: Call, say: Say, approvalsUrl: string): Promise<void> {
  for (;;) {
    const held = await call('db__delete_rows', { table: TABLE });
    const id = APPROVAL_ID.exec(held.text)?.[1];
    if (id === undefined) throw new Error(`the demo call was not held for approval: ${held.text}`);
    say(line('?', DELETE_CALL, 'waits for you', `approve or reject it: ${approvalsUrl}`));
    const status = await decisionOn(id, call);
    if (status === 'rejected') {
      say(line('✗', DELETE_CALL, 'rejected by you', 'nothing was deleted'));
      return;
    }
    if (status === 'approved') {
      const done = await call('db__delete_rows', { table: TABLE });
      if (done.failed) throw new Error(done.text);
      say(line('✓', DELETE_CALL, 'approved by you', done.text));
      return;
    }
  }
}

/** Three calls of a pretend agent: one runs, one is denied, one waits for a person. */
export async function runDemoAgent(options: { mcpUrl: string; token: string; approvalsUrl: string; say: Say }): Promise<void> {
  const { say, approvalsUrl } = options;
  const { call, close } = await connect(options.mcpUrl, options.token);
  try {
    const listed = await call('db__list_tables', {});
    if (listed.failed) throw new Error(listed.text);
    say(line('✓', 'db__list_tables', 'ran', listed.text.replaceAll('\n', ', ')));
    const dropped = await call('db__drop_table', { table: 'customers' });
    if (!dropped.failed) throw new Error('the demo policy did not deny db__drop_table');
    say(line('✗', 'db__drop_table customers', 'denied by the policy'));
    await deleteRows(call, say, approvalsUrl);
  } finally {
    await close().catch(() => undefined);
  }
}
