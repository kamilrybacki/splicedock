// Client-side assets for the add-tool wizard (/admin/tools/new).
//
// All tool data is entered by the operator into Alpine state and POSTed to the
// existing /api/v1/tools endpoint, which zod-validates server-side. No
// user-controlled value is ever interpolated into an HTML/JS string on the
// server — the form is static markup; values live only in Alpine reactive state.
//
// Scope: http, cli and mcp_proxy (via /api/v1/mcp-upstreams) runtime tools;
// cli_passthrough must go in the gateway YAML. Added tools persist via the
// runtime_tools table and survive restarts.

// Styling is Tailwind classes in tool-new.ts; only the x-cloak rule lives here.
export const ADD_TOOL_STYLES: string = `
[x-cloak] { display: none !important; }
`;

export const ADD_TOOL_ALPINE: string = `
document.addEventListener('alpine:init', () => {
  Alpine.data('addToolForm', () => ({
    steps: ['Driver', 'Details', 'Configuration', 'Review'],
    step: 0, formError: '',
    type: '',
    name: '', namespace: '', description: '',
    method: 'GET', url: '',
    command: '', timeoutMs: 30000,
    params: [], nextParamId: 0,
    argInput: '', args: [],
    envInput: '', envs: [],
    host: '', port: 8000, transport: 'streamable_http',
    authType: 'none',
    authToken: '', authUser: '', authPass: '', authHeaderName: '', authHeaderValue: '',
    msg: '', msgError: false, busy: false,
    runtimeTools: [],
    proposalId: '', proposalToolId: '', proposalBy: '', proposalRationale: '',
    proposalAuthHint: '', proposalMatchingProfiles: [],

    init() { this.refresh(); this.loadProposalFromQuery(); },

    async loadProposalFromQuery() {
      try {
        const pid = new URLSearchParams(window.location.search).get('proposal');
        if (!pid) return;
        const res = await fetch('/api/v1/tool-proposals/' + encodeURIComponent(pid), { headers: { 'accept': 'application/json' } });
        if (!res.ok) { this.formError = 'Could not load tool proposal (HTTP ' + res.status + ').'; return; }
        const body = await res.json();
        const p = body && body.data;
        if (!p || !p.config) return;
        const c = p.config;
        this.proposalId = p.id || pid;
        this.proposalToolId = p.toolId || '';
        this.proposalBy = p.proposedBy || '';
        this.proposalRationale = p.rationale || '';
        this.proposalMatchingProfiles = Array.isArray(p.matchingProfiles) ? p.matchingProfiles : [];
        this.type = c.type || '';
        this.name = c.name || '';
        this.namespace = c.namespace || '';
        this.description = c.description || '';
        if (c.type === 'http') {
          this.method = c.method || 'GET';
          this.url = c.url || '';
          this.params = Array.isArray(c.params) ? c.params.map(pr => ({
            _id: this.nextParamId++, name: pr.name || '', in: pr.in || 'query', required: !!pr.required, default: pr.default || '',
          })) : [];
        } else if (c.type === 'mcp_proxy') {
          this.host = c.service_dns || '';
          this.port = Number(c.port) || 8000;
          this.transport = c.transport || 'streamable_http';
        } else if (c.type === 'cli') {
          this.command = c.command || '';
          this.args = Array.isArray(c.args) ? [...c.args] : [];
          this.envs = Array.isArray(c.env) ? [...c.env] : [];
          this.timeoutMs = Number(c.timeout_ms) || 30000;
          this.params = Array.isArray(c.params) ? c.params.map(pr => ({
            _id: this.nextParamId++, name: pr.name || '', in: pr.in || 'query', required: !!pr.required, default: pr.default || '',
          })) : [];
        }
        // Auth credentials are NEVER prefilled from proposals; operator supplies env:/vault: refs.
        if (p.authRequirement && p.authRequirement.type && p.authRequirement.type !== 'none') {
          this.authType = p.authRequirement.type;
          this.authHeaderName = p.authRequirement.headerName || '';
          this.proposalAuthHint = p.authRequirement.hint || '';
          this.goTo(2);
        } else {
          this.authType = 'none';
          this.proposalAuthHint = '';
          this.goTo(3);
        }
      } catch {
        this.formError = 'Could not load tool proposal.';
      }
    },

    addParam() { this.params.push({ _id: this.nextParamId++, name: '', in: 'query', required: false, default: '' }); },
    removeParam(i) { this.params.splice(i, 1); },
    addArg() { const v = this.argInput.trim(); if (v) { this.args.push(v); this.argInput = ''; } },
    removeArg(i) { this.args.splice(i, 1); },
    addEnv() { const v = this.envInput.trim(); if (v) { this.envs.push(v); this.envInput = ''; } },
    removeEnv(i) { this.envs.splice(i, 1); },

    get toolId() {
      if (this.type === 'mcp_proxy') return this.name.trim() || 'name';
      return (this.namespace.trim() || 'namespace') + '__' + (this.name.trim() || 'name');
    },

    goTo(step) {
      this.step = step;
      this.formError = '';
      this.$nextTick(() => this.$root.querySelectorAll('.tool-wizard > section')[step]?.querySelector('h3')?.focus());
    },

    back() {
      if (!this.busy && this.step > 0) this.goTo(this.step - 1);
    },

    advance() {
      if (this.busy) return;
      this.formError = this.validateStep();
      if (this.formError) return;
      if (this.step === this.steps.length - 1) return this.submit();
      if (this.step === 2 && this.type === 'cli') {
        this.addArg();
        this.addEnv();
      }
      this.goTo(this.step + 1);
    },

    validateStep() {
      if (this.step === 0 && !this.type) return 'Choose a driver to continue.';
      if (this.step === 1 && this.type === 'mcp_proxy') {
        return /^[a-z0-9][a-z0-9_-]*$/.test(this.name.trim()) ? '' : 'Name must be lowercase letters, digits, - or _.';
      }
      if (this.step === 1 && !(this.namespace.trim() && this.name.trim() && this.description.trim())) {
        return 'Enter a namespace, a name, and a description.';
      }
      if (this.step !== 2) return '';
      if (this.params.some(param => !param.name.trim())) return 'Name or remove each parameter in the optional settings.';
      if (this.type === 'mcp_proxy') {
        if (!this.host.trim() || /[\\s/:]/.test(this.host.trim())) return 'Enter a bare hostname (no scheme, port or path).';
        const port = Number(this.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return 'Enter a port between 1 and 65535.';
        return this.authError();
      }
      if (this.type === 'cli') {
        if (!/^[a-zA-Z0-9_-]+$/.test(this.command.trim())) return 'Enter a bare executable name, such as node.';
        const timeout = this.timeoutMs === '' || this.timeoutMs == null ? 30000 : Number(this.timeoutMs);
        if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 300000) return 'Enter a timeout between 1,000 and 300,000 ms.';
        return '';
      }
      try {
        const url = new URL(this.url.trim().replace(/{[^{}]+}/g, '1'));
        if (!['http:', 'https:'].includes(url.protocol)) return 'Enter an HTTP or HTTPS endpoint URL.';
      } catch { return 'Enter an HTTP or HTTPS endpoint URL.'; }
      return this.authError();
    },

    authError() {
      const refs = {
        none: [],
        bearer: [this.authToken],
        basic: [this.authUser, this.authPass],
        header: [this.authHeaderValue],
      }[this.authType];
      if (this.authType === 'header' && !this.authHeaderName.trim()) return 'Enter the header name.';
      if (refs.some(ref => !/^(env:|vault:).+/.test(ref.trim()))) return 'Enter an env: or vault: reference for each credential.';
      return '';
    },

    _auth() {
      if (this.authType === 'bearer') return { type: 'bearer', token: { from: this.authToken.trim() } };
      if (this.authType === 'basic') return { type: 'basic', username: { from: this.authUser.trim() }, password: { from: this.authPass.trim() } };
      if (this.authType === 'header') return { type: 'header', name: this.authHeaderName.trim(), value: { from: this.authHeaderValue.trim() } };
      return { type: 'none' };
    },

    _buildConfig() {
      if (this.type === 'mcp_proxy') {
        const cfg = { type: 'mcp_proxy', name: this.name.trim(), service_dns: this.host.trim(), port: Number(this.port), transport: this.transport, auth: this._auth() };
        if (this.description.trim()) cfg.description = this.description.trim();
        return cfg;
      }
      const params = this.params
        .filter(p => p.name.trim())
        .map(p => {
          const o = { name: p.name.trim(), in: p.in, required: !!p.required };
          if (p.default && p.default.trim()) o.default = p.default.trim();
          return o;
        });
      if (this.type === 'cli') {
        return {
          type: 'cli',
          name: this.name.trim(),
          namespace: this.namespace.trim(),
          description: this.description.trim(),
          command: this.command.trim(),
          args: [...this.args],
          params,
          timeout_ms: Number(this.timeoutMs) || 30000,
          env: [...this.envs],
          auth: 'none',
        };
      }
      let auth = { type: 'none' };
      if (this.authType === 'bearer') auth = { type: 'bearer', token: { from: this.authToken.trim() } };
      else if (this.authType === 'basic') auth = { type: 'basic', username: { from: this.authUser.trim() }, password: { from: this.authPass.trim() } };
      else if (this.authType === 'header') auth = { type: 'header', name: this.authHeaderName.trim(), value: { from: this.authHeaderValue.trim() } };
      return {
        type: 'http',
        name: this.name.trim(),
        namespace: this.namespace.trim(),
        description: this.description.trim(),
        method: this.method,
        url: this.url.trim(),
        params,
        auth,
      };
    },

    async submit() {
      this.busy = true; this.msg = ''; this.msgError = false;
      const id = this.toolId;
      try {
        const res = await fetch(this.type === 'mcp_proxy' ? '/api/v1/mcp-upstreams' : '/api/v1/tools', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(this._buildConfig()),
        });
        if (res.status === 201) {
          if (this.proposalId) {
            await fetch('/api/v1/tool-proposals/' + encodeURIComponent(this.proposalId) + '/complete', {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
            }).catch(() => {});
          }
          this.msg = 'Added ' + id + '.';
          this._reset();
          this.goTo(0);
          await this.refresh();
        } else {
          const j = await res.json().catch(() => ({}));
          if (j && j.error && Array.isArray(j.error.details) && j.error.details.length) {
            const d = j.error.details[0];
            this.formError = 'Invalid configuration: ' + (d.path ? d.path.join('.') + ': ' : '') + d.message;
          } else {
            this.formError = (j && j.error && j.error.message) || ('HTTP ' + res.status);
          }
        }
      } catch (e) {
        this.formError = 'Could not save tool: ' + (e && e.message ? e.message : String(e));
      } finally {
        this.busy = false;
      }
    },

    _reset() {
      this.type = ''; this.method = 'GET'; this.timeoutMs = 30000;
      this.argInput = ''; this.envInput = '';
      this.name = ''; this.namespace = ''; this.description = '';
      this.url = ''; this.command = '';
      this.params = []; this.args = []; this.envs = [];
      this.authType = 'none'; this.authToken = ''; this.authUser = ''; this.authPass = '';
      this.authHeaderName = ''; this.authHeaderValue = '';
      this.host = ''; this.port = 8000; this.transport = 'streamable_http';
      this.proposalId = ''; this.proposalToolId = ''; this.proposalBy = ''; this.proposalRationale = '';
      this.proposalAuthHint = ''; this.proposalMatchingProfiles = [];
    },

    async refresh() {
      try {
        // source=runtime filters server-side so UI-added tools are never hidden
        // behind file tools on a paginated first page.
        const res = await fetch('/api/v1/tools?source=runtime&per_page=100', { headers: { 'accept': 'application/json' } });
        if (!res.ok) return;
        const j = await res.json();
        const data = (j && Array.isArray(j.data)) ? j.data : [];
        this.runtimeTools = data
          .map(t => ({ id: t.id, driver: t.driver }))
          .sort((a, b) => a.id.localeCompare(b.id));
        const up = await fetch('/api/v1/mcp-upstreams', { headers: { 'accept': 'application/json' } });
        if (up.ok) {
          const uj = await up.json();
          const ups = (uj && Array.isArray(uj.data) ? uj.data : []).filter(u => u.source === 'runtime')
            .map(u => ({ id: u.name, driver: 'mcp_proxy' }));
          this.runtimeTools = [...ups, ...this.runtimeTools];
        }
      } catch { /* leave list as-is on transient error */ }
    },

    async removeTool(id) {
      if (!confirm('Delete runtime tool ' + id + '?')) return;
      try {
        const isUp = (this.runtimeTools.find(t => t.id === id) || {}).driver === 'mcp_proxy';
        const res = await fetch((isUp ? '/api/v1/mcp-upstreams/' : '/api/v1/tools/') + encodeURIComponent(id), { method: 'DELETE' });
        if (res.status === 204) { this.msg = 'deleted ' + id; this.msgError = false; await this.refresh(); }
        else { const j = await res.json().catch(() => ({})); this.msg = (j && j.error && j.error.message) || ('HTTP ' + res.status); this.msgError = true; }
      } catch (e) {
        this.msg = 'failed: ' + (e && e.message ? e.message : String(e)); this.msgError = true;
      }
    },
  }));
});
`;
