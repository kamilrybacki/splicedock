# Security keys for strong approvals

A tool with `require_strong: true` needs a physical security key for each approval. This guide is for
the person who looks after the keys: which ones work, how to enroll, test and revoke them, and what to
do when one is lost. How to mark a tool, and what the agent sees, is in
[Access policy](../access-policy.md#strong-approval).

## Before you start

- Serve the admin port [over HTTPS](../self-hosting.md#https-and-a-reverse-proxy).
- Get two security keys and set a PIN on each, with the software of its maker or of your system.
- Get the root certificate that the maker uses for the attestation of your model, from the maker's own
  website. A maker can have several: YubiKeys with firmware 5.7.4 or later have
  [a newer one](https://developers.yubico.com/U2F/Attestation_and_Metadata/) than those before.
- If the maker has an intermediate certificate for your model as well, get that one too and list both.
  Some keys send only their own certificate, so the gateway needs the intermediate one from you.

```yaml
server:
  consent:
    rp_id: splicedock.example.com
    origin: https://splicedock.example.com
    hardware_roots:
      - |
        -----BEGIN CERTIFICATE-----
        ...
        -----END CERTIFICATE-----
```

`origin` is the address of the admin UI without a slash at the end. `rp_id` is its host name, or a
domain above it. The gateway does not start without the two, unless you set `enabled: false`.
`hardware_roots` takes one certificate per entry, as PEM text or as the base64 text in it.
`server.consent` is read at the start, so restart the gateway after each change.

Every key that a certificate in `hardware_roots` vouches for can be enrolled. List only certificates
that stand for hardware keys, and compare the fingerprint with the one the maker publishes:

```bash
openssl x509 -in root.pem -noout -subject -fingerprint -sha256
```

## Which keys work

A key has to meet all of these:

- It is a separate FIDO2 key, not one built into the computer or the phone.
- It checks a PIN or a fingerprint each time.
- It proves its maker with a `packed` attestation, and the certificate chain ends at one of
  `hardware_roots`. No certificate of the chain is revoked. If a certificate names a list of revoked
  certificates, the gateway loads it while you enroll. A list that cannot be loaded does not stop you.
- Its signature counter starts at 1 or more and grows with each use.
- The credential stays on the key. Synced passkeys are refused.

## Enroll two keys

1. Sign in to the admin UI at its HTTPS address, then open `/api/v1/webauthn/enroll` there.
2. Connect the first key, enter a label such as `primary` and press **Enroll security key**. A label
   can have letters, digits, spaces, `-` and `_`, up to 64 characters.
3. Repeat with the second key and the label `backup`. Keep that one in another safe place.

The page shows the id of each key. A refusal comes with its reason:

| Answer | Meaning |
| --- | --- |
| `hardware_trust_unconfigured` | `hardware_roots` is empty. |
| `hardware_trust_unreadable` | An entry of `hardware_roots` cannot be read as a certificate. |
| `bad_attestation` | No certificate in `hardware_roots` fits this key, for example because the intermediate one is missing, one of its certificates is revoked, or it is not [a key that works](#which-keys-work). |
| `origin_refused` | The page is open at another address than `server.consent.origin`. |
| `disabled` | `server.consent.enabled` is `false`. |
| A message of the browser | The key was not touched within two minutes, or somebody cancelled. |

Enrolling and revoking a key takes an admin sign-in, not a key. Keep the admin token where no agent
can read it.

## Test each key

1. Let an agent make a harmless call that needs a strong approval.
2. Open the request in the admin UI. It says **Hardware key tap**. Press **Approve**.
3. Compare the call, the profile and the token on the page that opens, then press **Approve with
   security key** and touch the key.
4. Let the agent send the same call again. It runs once.

Opening the page approves nothing. Its link works for one decision, for at most `link_ttl_seconds`
(default and maximum 600), and a newer link replaces it. You have two minutes to touch the key. After
`max_attempts` failed checks (default and maximum 3) the gateway rejects the request.

## List and revoke keys

```bash
curl --fail-with-body https://splicedock.example.com/api/v1/webauthn/credentials \
  -H "Authorization: Bearer $SPLICEDOCK_ADMIN_TOKEN"
```

The answer has the `id`, `label`, `created_at` and `last_used_at` (in milliseconds) of each key in use.
`trusted: false` marks a key that was [enrolled under other roots](#change-hardware_roots). It cannot
approve.

```bash
curl --fail-with-body -X DELETE https://splicedock.example.com/api/v1/webauthn/credentials/<id> \
  -H "Authorization: Bearer $SPLICEDOCK_ADMIN_TOKEN"
```

A revoked key stops working at once. When a key is lost, enroll and test its replacement, then revoke
the lost one.

The gateway revokes a key by itself when its signature counter goes back, because a copy of the key
could be the reason. `splicedock_consent_total{event="clone_suspected"}` counts these cases.

The keys are in the gateway's database. After you restore an older backup, revoke again what you have
revoked since.

## Change `hardware_roots`

A key is tied to the exact list it was enrolled under, including the order. After any change to
`hardware_roots` no enrolled key can approve, so plan the change:

1. Change the list and restart the gateway.
2. Enroll and test both keys again.
3. Revoke the entries with `trusted: false`.

## All keys are lost

There is no recovery code. The admin token is enough to enroll new keys:

1. If somebody else may have the admin token too, change it first and restart the gateway.
2. Sign in, then enroll and test two new keys.
3. Revoke the lost ones.
4. Reject the waiting requests that you do not know.

## Turn strong approvals off

Set `server.consent.enabled: false` and restart the gateway. The calls that need a key are still held,
and nobody can approve them: they never fall back to a normal approval. An approval given with a key
before the change does not count either. The enrolled keys stay in the database.

To let a tool run with a normal approval, remove `require_strong` from its policy entry. Two cases need a
key all the same: `gh repo delete`, and CLI passthrough calls after the
[circuit breaker](https://docs.splicedock.dev/policy-mechanisms.html#breaker) has opened in `enforce`
mode, until it is closed again.

## One-time credentials for scripts

A script of yours can approve a held call in place of a person. This is off by default, covers normal
approvals only, and also works with `server.consent.enabled: false`.

```yaml
server:
  consent:
    weak:
      enabled: true
      ttl_seconds: 120    # how long the credential works, and how old the request may be
      max_attempts: 3     # failed checks until the request is rejected
```

1. Issue a credential for one profile token, with the admin token:
   `POST /api/v1/profile-tokens/<token-id>/consent-credential`. The answer shows `data.credential`
   once. A new credential replaces the former one.
2. Approve with it on the admin port: `POST /api/v1/consent/weak/<approval-id>/approve`, with the
   profile token as the bearer token and `{"credential": "..."}` as the body.

A credential approves one request of its own profile token. Whoever has both the token and the
credential can approve, so do not give the credential to the agent, and do not use this for calls that
destroy something.
