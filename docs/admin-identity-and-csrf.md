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

### How long a sign-in lasts

A browser stays signed in for 8 hours. For the app on your own phone that is short: set
`server.admin_session_hours` to up to 720 (30 days). The time counts from the sign-in, and a restart of the
gateway does not end it. The cookie holds the admin token, so whoever has the unlocked phone is an
administrator. To sign everybody out, change the token.

A sign-in service in front of the admin UI has a time of its own. The shorter of the two counts.

### Sign-in by a proxy

A proxy that signs people in itself, such as Caddy with Authelia, can open the admin UI for them, so that
they need no administrator token. Set `SPLICEDOCK_AUTHELIA_SECRET` to a long random value and let the
proxy send it with every request that it has checked:

```
splicedock.example.com {
    # forward_auth to your sign-in service comes first
    reverse_proxy 127.0.0.1:8789 {
        header_up X-Splicedock-Authelia {$SPLICEDOCK_AUTHELIA_SECRET}
    }
}
```

- A page under `/admin/` that is opened with this header starts a session. The admin API then accepts the
  session cookie. It does not accept the header alone.
- Everybody who comes in this way is `admin`, whatever name the proxy knows. For approvals with a name,
  use named tokens.
- Whoever knows the value is an administrator. Keep it like the administrator token, and let nobody reach
  the admin port past the proxy.

### Decisions without a person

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
