/** The profile that the demo agent and the visitor's own agent use. */
export const DEMO_PROFILE = 'demo';

export interface DemoAddresses {
  /** Interface for both ports. Loopback, except inside a container. */
  readonly host: string;
  readonly mcpPort: number;
  readonly adminPort: number;
  readonly databaseUrl: string;
}

/**
 * Configuration of `splicedock demo`. JSON is valid YAML, so the gateway reads it like any other file.
 * No command is on the CLI whitelist: whoever signs in to the demo cannot make it run a program.
 */
export function demoConfig({ host, mcpPort, adminPort, databaseUrl }: DemoAddresses): string {
  const table = { name: 'table', in: 'body', required: true, description: 'Name of the table' };
  const tool = (name: string, description: string, path: string, params: readonly object[] = []): object => ({
    type: 'http', namespace: 'db', name, description, method: 'POST', url: databaseUrl + path, params, auth: { type: 'none' },
  });
  const always = (name: string, action: 'deny' | 'approval'): object => ({ args: { rules: [{ name, when: { path: 'table', exists: true }, action }] } });
  return JSON.stringify({
    server: {
      host, port: mcpPort, admin_host: host, admin_port: adminPort,
      admin_token_env: 'SPLICEDOCK_ADMIN_TOKEN',
      consent: { enabled: false },
    },
    profiles: { default: { tools: ['__no_tools__'] }, [DEMO_PROFILE]: { tools: ['db__*'] } },
    policy_defaults: {
      delete_rows: always('deleting-needs-a-person', 'approval'),
      drop_table: always('never-drop-a-table', 'deny'),
    },
    tools: [
      tool('list_tables', 'List the tables of the demo database and how many rows they have', '/tables'),
      tool('delete_rows', 'Delete all rows of a table in the demo database', '/delete-rows', [table]),
      tool('drop_table', 'Drop a table of the demo database', '/drop-table', [table]),
    ],
  }, null, 2);
}
