// Runs the client script of the tool page with a stand-in for Alpine: what the
// page saves must be what it loaded plus what was edited. As in Alpine, $root is
// the component and $el the element an event came from, such as the Save button.

import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { cliToolPolicySchema } from '../../../src/config/schema.js';
import { renderToolDetail } from '../../../src/services/admin/adapters/fastify/web/pages/tools/detail/index.js';
import { TOOL_DETAIL_ALPINE } from '../../../src/services/admin/adapters/fastify/web/pages/tools/detail/assets.js';

interface Editor {
  policy: Record<string, unknown>;
  inputs: Record<string, string>;
  msg: string;
  msgError: boolean;
  dryArgv: string;
  dryError: string;
  dryResult: { decision: string } | null;
  init(): void;
  addTag(field: string, key: string): void;
  removeTag(field: string, i: number): void;
  addGroup(field: string): void;
  removeGroup(field: string, i: number): void;
  addGroupTag(field: string, gi: number, key: string): void;
  handleTagKey(e: unknown, field: string, key: string): void;
  handleGroupTagKey(e: unknown, field: string, gi: number, key: string): void;
  applyOverride(): Promise<void>;
  runDryRun(): Promise<void>;
  importJson(ev: unknown): void;
}

const FULL_CLI = {
  allow_subcommands: ['pr', 'issue'],
  approval_subcommands: ['release'],
  allow_subcommand_paths: [['pr', 'list'], ['pr', 'merge']],
  approval_subcommand_paths: [['pr', 'merge']],
  deny_args: ['--force'],
  deny_args_regex: ['^--web'],
  deny_argv_regex: ['pr .* --admin'],
  require_args: ['--repo'],
  require_any_of: [['--squash', '--rebase']],
  max_args: 40,
  audit: true,
};
const ACCESS = { cli: FULL_CLI, args: { rules: [{ when: { path: 'cwd', exists: true }, action: 'deny' }] }, require_strong: true };

function open(policy: unknown, opts: { argv?: boolean; reply?: unknown } = {}) {
  const requests: Array<{ url: string; method: string; body: { policy: unknown; argv?: unknown } }> = [];
  let create: (() => Editor) | undefined;
  class FileReader {
    result = '';
    onload: () => void = () => undefined;
    readAsText(text: string): void { this.result = text; this.onload(); }
  }
  vm.runInNewContext(TOOL_DETAIL_ALPINE, {
    document: { addEventListener: (_name: string, run: () => void) => run() },
    Alpine: { data: (_name: string, factory: () => Editor) => { create = factory; } },
    location: { reload: () => undefined },
    setTimeout: () => 0,
    FileReader,
    fetch: async (url: string, init: { method: string; body: string }) => {
      requests.push({ url, method: init.method, body: JSON.parse(init.body) as { policy: unknown } });
      return { ok: true, status: 200, json: async () => opts.reply ?? {} };
    },
  });
  const editor = create!();
  const dataset = { tool: 'gh', profile: '', policy: JSON.stringify(policy), filePolicy: 'null', argv: String(opts.argv ?? true) };
  Object.assign(editor, { $root: { dataset }, $el: { dataset: {} } });
  editor.init();
  return { editor, requests };
}

// Values cross from the vm realm, so compare plain copies.
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('policy editor of the tool page', () => {
  it('saves an untouched policy exactly as it was loaded', async () => {
    const { editor, requests } = open(ACCESS);
    await editor.applyOverride();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: '/api/v1/policies/gh', method: 'PUT' });
    expect(requests[0]?.body.policy).toEqual(ACCESS);
  });

  it('knows every key of a cli policy', () => {
    const removed = ['value_flags', 'boolean_flags', 'on_violation'];
    const keys = Object.keys(cliToolPolicySchema.shape).filter((key) => !removed.includes(key));
    expect(Object.keys(open({}).editor.policy).sort()).toEqual(keys.sort());
  });

  it('edits approval rules as lists of their own', async () => {
    const { editor, requests } = open({ cli: { deny_subcommands: ['auth'] } });
    editor.inputs['in_approval_subcommands'] = 'release';
    editor.addTag('approval_subcommands', 'in_approval_subcommands');
    editor.addGroup('approval_subcommand_paths');
    for (const word of ['pr', 'merge']) {
      editor.inputs['approval_subcommand_paths_g_0'] = word;
      editor.addGroupTag('approval_subcommand_paths', 0, 'approval_subcommand_paths_g_0');
    }
    await editor.applyOverride();
    expect(plain(requests[0]?.body.policy)).toEqual({ cli: {
      deny_subcommands: ['auth'], approval_subcommands: ['release'], approval_subcommand_paths: [['pr', 'merge']], max_args: 256, audit: false,
    } });
  });

  it('ends the name of a subcommand at a comma, and keeps the comma in arguments and patterns', () => {
    const { editor } = open({});
    /** Types into a field as a browser does: a key adds its character unless the page prevents it. */
    const type = (field: string, text: string, group?: number): void => {
      const key = group === undefined ? `in_${field}` : `${field}_g_${group}`;
      for (const char of [...text, 'Enter']) {
        let prevented = false;
        const event = { key: char, preventDefault: () => { prevented = true; } };
        if (group === undefined) editor.handleTagKey(event, field, key); else editor.handleGroupTagKey(event, field, group, key);
        if (!prevented && char !== 'Enter') editor.inputs[key] = (editor.inputs[key] ?? '') + char;
      }
    };
    type('deny_subcommands', 'delete,apply');
    type('deny_args', '-o=name,json');
    type('deny_args_regex', '^.{1,40}-prod$');
    type('deny_argv_regex', '^delete .{1,40}-prod$');
    type('require_args', '--fields=id,name');
    editor.addGroup('deny_subcommand_paths');
    type('deny_subcommand_paths', 'pr,merge', 0);
    editor.addGroup('require_any_of');
    type('require_any_of', '--only=a,b', 0);
    expect(plain(editor.policy)).toMatchObject({
      deny_subcommands: ['delete', 'apply'], deny_args: ['-o=name,json'], deny_args_regex: ['^.{1,40}-prod$'],
      deny_argv_regex: ['^delete .{1,40}-prod$'], require_args: ['--fields=id,name'],
      deny_subcommand_paths: [['pr', 'merge']], require_any_of: [['--only=a,b']],
    });
  });

  it('sends a key it does not know, so that the server can refuse it', async () => {
    const { editor, requests } = open({ cli: { deny_subcomands: ['rm'] } });
    await editor.applyOverride();
    expect(requests[0]?.body.policy).toMatchObject({ cli: { deny_subcomands: ['rm'] } });
  });

  it('does not save while something is typed but not added, or a group is empty', async () => {
    const { editor, requests } = open(ACCESS);
    editor.inputs['in_deny_args'] = '--admin';
    await editor.applyOverride();
    expect(editor.msg).toBe('press Enter to add "--admin" first');
    editor.addTag('deny_args', 'in_deny_args');
    editor.addGroup('allow_subcommand_paths');
    await editor.applyOverride();
    expect(editor.msg).toBe('fill in or remove the empty group in allow_subcommand_paths');
    expect(editor.msgError).toBe(true);
    expect(requests).toHaveLength(0);
    editor.inputs['allow_subcommand_paths_g_2'] = 'half typed';
    editor.removeGroup('allow_subcommand_paths', 2);
    await editor.applyOverride();
    expect(requests).toHaveLength(1);
  });

  it('dry-runs the whole policy and shows the decision of the server', async () => {
    const { editor, requests } = open(ACCESS, { reply: { data: { ok: false, decision: 'approval', rule: 'approval_subcommand_paths' } } });
    editor.dryArgv = 'pr merge 12';
    await editor.runDryRun();
    expect(requests[0]).toMatchObject({ url: '/api/v1/policies/gh/dry-run', body: { argv: ['pr', 'merge', '12'], policy: ACCESS } });
    expect(editor.dryResult?.decision).toBe('approval');
  });

  it('imports a full policy or a bare cli policy, and nothing else', () => {
    const { editor } = open({});
    const load = (value: unknown): void => { editor.importJson({ target: { files: [JSON.stringify(value)], value: '' } }); };
    load(ACCESS);
    expect(plain(editor.policy['approval_subcommand_paths'])).toEqual([['pr', 'merge']]);
    load({ deny_subcommands: ['auth'] });
    expect(plain(editor.policy['deny_subcommands'])).toEqual(['auth']);
    load([]);
    expect(editor.msg).toBe('not imported: expected an object');
    expect(plain(editor.policy['deny_subcommands'])).toEqual(['auth']);
  });

  it('never adds cli rules to a tool with named arguments', async () => {
    const policy = { args: ACCESS.args, require_strong: true };
    const { editor, requests } = open(policy, { argv: false });
    await editor.applyOverride();
    expect(requests[0]?.body.policy).toEqual(policy);
    editor.importJson({ target: { files: [JSON.stringify({ deny_subcommands: ['rm'] })], value: '' } });
    expect(editor.msg).toMatch(/takes args rules and require_strong only/);
  });
});

describe('policy editor markup', () => {
  const view = { tool: 'x', view: { tool: 'x', file_policy: null, override: null, effective: null }, metric: null, recent: [] };

  it('has a field for each approval list and a dry run for tools with an argv', () => {
    const html = renderToolDetail({ ...view, takesArgv: true });
    expect(html).toContain('in policy.approval_subcommands');
    expect(html).toContain('in policy.approval_subcommand_paths');
    expect(html).toContain('Dry-run argv');
    expect(html).toContain('data-argv="true"');
  });

  it('shows only what applies to a tool with named arguments', () => {
    const html = renderToolDetail({ ...view, takesArgv: false });
    expect(html).toContain('data-argv="false"');
    expect(html).toContain('This tool takes named arguments');
    expect(html).toContain('import JSON');
    for (const absent of ['in policy.deny_subcommands', 'Dry-run argv']) expect(html).not.toContain(absent);
  });
});
