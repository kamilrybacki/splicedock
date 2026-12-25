// Alpine.js component body for the tool detail policy editor.
//
// Kept in a separate module so tool-detail.ts stays focused on HTML
// composition. The string is embedded verbatim inside a <script> block; no server-side interpolation happens here, so they are static.

// Alpine component body. State + methods are documented in tool-detail.ts.
// The component bootstraps from data-* attributes on its root element:
//   data-tool         the tool name (used in API URLs)
//   data-policy       JSON of the active policy (override ?? effective ?? {})
//   data-file-policy  JSON of the file policy (or null)
//   data-argv         "true" when the tool takes argv, so cli rules apply to it
export const TOOL_DETAIL_ALPINE: string = `
document.addEventListener('alpine:init', () => {
  // The lists of a cli policy, under their API names. The page keeps them one to one,
  // so it saves exactly what it loaded plus what was edited.
  const LISTS = ['allow_subcommands', 'deny_subcommands', 'approval_subcommands',
    'deny_args', 'deny_args_regex', 'deny_argv_regex', 'require_args'];
  const GROUPS = ['allow_subcommand_paths', 'deny_subcommand_paths', 'approval_subcommand_paths', 'require_any_of'];
  Alpine.data('policyEditor', () => ({
    policy: {
      ...Object.fromEntries([...LISTS, ...GROUPS].map(name => [name, []])),
      max_args: 256, audit: false,
    },
    tool: '', access: {}, other: {}, argv: true, scopeProfile: '', inputs: {}, msg: '', msgError: false, showDiff: false,
    filePolicyJson: '', dryArgv: '', dryResult: null, dryError: '',
    _loadFrom(p) {
      this.inputs = {};
      // A key this page does not know stays in the payload: the server accepts or refuses it.
      this.other = Object.fromEntries(Object.entries(p).filter(([key]) => !(key in this.policy)));
      for (const name of LISTS) this.policy[name] = Array.isArray(p[name]) ? [...p[name]] : [];
      for (const name of GROUPS) this.policy[name] = Array.isArray(p[name]) ? p[name].map(g => Array.isArray(g) ? [...g] : []) : [];
      const n = p.max_args;
      this.policy.max_args = Number.isFinite(n) && n >= 1 ? n : 256;
      this.policy.audit = !!p.audit;
    },
    policyUrl(suffix) {
      const base = '/api/v1/policies/' + encodeURIComponent(this.tool) + (suffix || '');
      return this.scopeProfile ? base + '?profile=' + encodeURIComponent(this.scopeProfile) : base;
    },
    init() {
      // Read everything here: in a click handler $el is the button, not this component's root.
      const data = this.$root.dataset;
      this.tool = data.tool;
      this.scopeProfile = data.profile || '';
      this.argv = data.argv !== 'false';
      try {
        const raw = data.policy || '{}';
        const fileRaw = data.filePolicy || 'null';
        this.filePolicyJson = JSON.stringify(JSON.parse(fileRaw) || {}, null, 2);
        const p = JSON.parse(raw) || {};
        // The server sends a ToolAccessPolicy {cli?, args?, require_strong?};
        // this editor edits only the cli part and keeps the rest on save.
        this.access = (p && typeof p === 'object' && !Array.isArray(p)) ? p : {};
        this._loadFrom(this.access.cli || {});
      } catch (e) {
        this.msg = 'failed to parse server policy: ' + (e && e.message ? e.message : String(e));
        this.msgError = true;
      }
    },
    toApiPayload() {
      const n = this.policy.max_args;
      const out = { ...this.other, max_args: Number.isFinite(n) && n >= 1 ? n : 256, audit: !!this.policy.audit };
      for (const name of LISTS) if (this.policy[name].length) out[name] = [...this.policy[name]];
      for (const name of GROUPS) if (this.policy[name].length) out[name] = this.policy[name].map(g => [...g]);
      return out;
    },
    toAccessPayload() { return this.argv ? { ...this.access, cli: this.toApiPayload() } : { ...this.access }; },
    // Something typed but not added would be missing from the saved policy.
    unfinished() {
      const typed = Object.values(this.inputs).map(v => (v || '').trim()).find(Boolean);
      if (typed) return 'press Enter to add "' + typed + '" first';
      const empty = GROUPS.find(name => this.policy[name].some(g => g.length === 0));
      return empty ? 'fill in or remove the empty group in ' + empty : '';
    },
    get jsonPreview() { return JSON.stringify(this.toAccessPayload(), null, 2); },
    addTag(field, key) {
      const v = (this.inputs[key] || '').trim(); if (!v) return;
      const a = this.policy[field]; if (!a.includes(v)) a.push(v); this.inputs[key] = '';
    },
    removeTag(field, i) { this.policy[field].splice(i, 1); },
    // A comma ends the name of a subcommand. In every other field it belongs to an argument
    // or a pattern: split at it, {1,40} would become two rules that match nothing.
    endsTag(e, field) { return e.key === 'Enter' || (e.key === ',' && field.includes('subcommand')); },
    handleTagKey(e, field, key) {
      if (this.endsTag(e, field)) { e.preventDefault(); this.addTag(field, key); }
      else if (e.key === 'Backspace' && !this.inputs[key] && this.policy[field].length) this.policy[field].pop();
    },
    addGroup(field) { this.policy[field].push([]); },
    removeGroup(field, i) {
      this.policy[field].splice(i, 1);
      // Inputs are keyed by position; drop the text typed for the removed group.
      for (const key of Object.keys(this.inputs)) if (key.startsWith(field + '_g_')) this.inputs[key] = '';
    },
    addGroupTag(field, gi, key) {
      const v = (this.inputs[key] || '').trim(); if (!v) return;
      const g = this.policy[field][gi]; if (g && !g.includes(v)) g.push(v); this.inputs[key] = '';
    },
    removeGroupTag(field, gi, ti) { this.policy[field][gi].splice(ti, 1); },
    handleGroupTagKey(e, field, gi, key) { if (this.endsTag(e, field)) { e.preventDefault(); this.addGroupTag(field, gi, key); } },
    isValidRegex(pat) { try { new RegExp(pat); return true; } catch (_) { return false; } },
    setMsg(text, isError) { this.msg = text || ''; this.msgError = !!isError; },
    async applyOverride() {
      const missing = this.unfinished();
      if (missing) { this.setMsg(missing, true); return; }
      this.setMsg('applying…', false);
      try {
        const res = await fetch(this.policyUrl(), {
          method: 'PUT', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ policy: this.toAccessPayload() }),
        });
        if (!res.ok) {
          let detail = '';
          try { const j = await res.json(); detail = (j && j.error && j.error.message) || ''; } catch (_) {}
          this.setMsg('failed: ' + (detail || ('HTTP ' + res.status)), true); return;
        }
        this.setMsg(this.scopeProfile ? 'saved for ' + this.scopeProfile : 'saved for all profiles', false);
        setTimeout(() => location.reload(), 600);
      } catch (e) { this.setMsg('failed: ' + (e && e.message ? e.message : String(e)), true); }
    },
    async clearOverride() {
      this.setMsg('clearing…', false);
      try {
        const res = await fetch(this.policyUrl(), { method: 'DELETE' });
        if (!res.ok) { this.setMsg('failed: HTTP ' + res.status, true); return; }
        this.setMsg('override cleared', false);
        setTimeout(() => location.reload(), 600);
      } catch (e) { this.setMsg('failed: ' + (e && e.message ? e.message : String(e)), true); }
    },
    exportJson() {
      const blob = new Blob([JSON.stringify(this.toAccessPayload(), null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = (this.tool || 'policy') + '-policy.json';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    importJson(ev) {
      const f = ev.target.files && ev.target.files[0]; if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(String(reader.result));
          if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('expected an object');
          const keys = Object.keys(data);
          const isAccess = keys.length > 0 && keys.every(k => k === 'cli' || k === 'args' || k === 'require_strong');
          if (isAccess) { this.access = data; this._loadFrom(data.cli || {}); }
          else if (this.argv) this._loadFrom(data);
          else throw new Error('this tool takes args rules and require_strong only');
          this.setMsg('imported', false);
        } catch (e) { this.setMsg('not imported: ' + (e && e.message ? e.message : String(e)), true); }
      };
      reader.readAsText(f); ev.target.value = '';
    },
    async runDryRun() {
      this.dryError = this.unfinished(); this.dryResult = null;
      if (this.dryError) return;
      const text = (this.dryArgv || '').trim();
      if (!text) { this.dryError = 'enter argv'; return; }
      let argv;
      if (text.startsWith('[')) {
        try { argv = JSON.parse(text); }
        catch (e) { this.dryError = 'invalid JSON: ' + (e && e.message ? e.message : String(e)); return; }
      } else { argv = text.split(/\\s+/); }
      if (!Array.isArray(argv) || !argv.every(a => typeof a === 'string')) {
        this.dryError = 'argv must be an array of strings'; return;
      }
      try {
        const res = await fetch(this.policyUrl('/dry-run'), {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ argv, policy: this.toAccessPayload() }),
        });
        const j = await res.json();
        if (!res.ok) { this.dryError = (j && j.error && j.error.message) || ('HTTP ' + res.status); return; }
        this.dryResult = j.data || j;
      } catch (e) { this.dryError = 'failed: ' + (e && e.message ? e.message : String(e)); }
    },
  }));
});
`;
