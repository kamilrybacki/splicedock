export const credentialExamples = [
  {
    id: 'mint-github',
    title: 'GitHub App → GH_TOKEN',
    provider: `credential_providers:
  github-app:
    type: command
    command: node
    args:
      - /app/scripts/mint/github-app-token.mjs
    env_allowlist:
      - GITHUB_APP_ID
      - GITHUB_APP_PRIVATE_KEY
      - GITHUB_APP_INSTALLATION_ID
    output:
      format: json
      expires_in_field: expires_in`,
    binding: `profiles:
  repo-reader:
    tools: ["gh__*"]
    credentials:
      gh:
        env:
          - name: GH_TOKEN
            mint: github-app`,
    detail: 'The helper issues an installation token. Splicedock passes it to the gh process as GH_TOKEN. The token carries the GitHub App installation’s permissions.',
  },
  {
    id: 'mint-vault',
    title: 'Vault → per-session MCP header',
    provider: `credential_providers:
  vault-token:
    type: command
    command: node
    args:
      - /app/scripts/mint/vault-token.mjs
      - "{profile}"
    env_allowlist: [VAULT_ADDR, VAULT_TOKEN]
    output:
      format: json
      expires_in_field: expires_in`,
    binding: `profiles:
  worker:
    tools: ["vault__*"]
    credentials:
      vault:
        auth:
          type: header
          name: X-Mcp-Env-VAULT_TOKEN
          value: { mint: vault-token }`,
    detail: 'The helper issues a Vault child token with a profile policy. mcp-bridge needs per-session mode and VAULT_TOKEN in MCP_ALLOWED_ENV.',
  },
  {
    id: 'mint-http',
    title: 'Custom issuer → HTTP bearer token',
    provider: `credential_providers:
  reports-token:
    type: command
    command: /opt/bin/mint-reports-token
    args: ["{profile}"]
    env_allowlist: [REPORTS_CLIENT_SECRET]
    output:
      format: json
      expires_in_field: expires_in`,
    binding: `profiles:
  analyst:
    tools: ["reports__*"]
    credentials:
      reports:
        auth:
          type: bearer
          token: { mint: reports-token }`,
    detail: 'This example assumes a reports HTTP backend and a helper supplied by your deployment. The helper prints JSON with token and expires_in. Splicedock sends the token in the Authorization header.',
  },
];
