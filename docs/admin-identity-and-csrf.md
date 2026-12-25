# Admin identity and CSRF protection

## Approver identity

When an admin approves or rejects in the admin UI or API, the recorded
`approver` is the authenticated admin identity, never a value from the request
body. `approver` in the body of `approve`/`reject` is still
accepted for compatibility but ignored.

- The legacy single admin token (`server.admin_token_env`) maps to the fixed
  identity `admin`.
- Named admin tokens (`server.admin_tokens`) map to their `name`:

```yaml
server:
  admin_token_env: SPLICEDOCK_ADMIN_TOKEN
  admin_tokens:
    - name: alice
      token_env: SPLICEDOCK_ADMIN_TOKEN_ALICE
    - name: bob
      token_file: /path/to/bob-token-file
```

Rules: names match `[A-Za-z0-9_.-]{1,64}` and are unique; `admin` is reserved;
each entry sets exactly one of `token_env` / `token_file`; two names must not
share the same token (the token in `admin_token_env` is not part of this check);
startup fails (without printing token values) if a source
is missing or empty. Named tokens also work for WebUI login. Token comparison
is constant-time. `admin_tokens` is omitted from YAML exports.

Other decisions do not name a person: an approval with a security key is recorded
as `webauthn`, a rejection on the consent page as `consent_link`, and a run under
a learned grant as `grant:<id>`.

## CSRF

State-changing requests (anything other than GET/HEAD/OPTIONS) authenticated
by the **session cookie** must send the header `x-splicedock-csrf` with any
non-empty value, such as `1`; otherwise they get HTTP 403 with the error code
`csrf`. Cross-site pages cannot set custom
headers without a CORS preflight, which the server does not grant. The bundled
WebUI adds the header automatically to same-origin fetches.

Requests authenticated with `Authorization: Bearer ...` are exempt.

Known limits: the form post `POST /admin/login` is outside the authenticated
scope and is not covered. The admin API has no Origin check, to avoid breaking
reverse-proxy setups. Only the pages for security keys have one: their requests
must come from `server.consent.origin`. The session cookie is SameSite=Strict.
