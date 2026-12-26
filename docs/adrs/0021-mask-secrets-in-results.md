# ADR 0021: Mask secrets in the results of MCP servers

**Date:** 2026-12-27
**Status:** Accepted. Changes ADR 0017 (defense layers), section 4: a result with a secret is masked,
not blocked, and it does not mark the session as sensitive.

## Context

The call guard compares every result of an MCP server with six patterns. A match blocks the whole
result. That has two faults.

- **It misses nearly everything.** On the 98 projects of [CredData](https://github.com/Samsung/CredData)
  that are described below, the patterns find 14% of the random keys and none of the short passwords.
- **It throws too much away.** One token in a log of 1 MiB costs the agent the log. `sk-learn-is-a-library-for-machine-learning`
  in the documentation of a package has the form of an `sk-` key, so the page never arrives.

More patterns would find more and block more. Blocking only works for rules that are hardly ever wrong.

## Decision

### 1. sito masks, and the patterns come after it

[sito](https://github.com/kamilrybacki/sito) is a small program that finds secrets with fixed rules, names such as
`DB_PASSWORD` and a small neural network, and puts a placeholder such as `[secret-1a2b]` in their place. It has the same
author as Splicedock. It runs on the machine of the gateway and connects to nothing.

- **It is a process per result.** `sito hook` reads JSON and writes JSON. A small result takes 3 ms, one of 1 MiB
  about 60 ms. The image contains it, pinned with a checksum like `gh` and `kubectl`. An installation from npm uses the one on
  the `PATH`.
- **The patterns run on what it leaves**, and mask as well. So everything they stopped before is still kept from
  the agent. A match needs a digit now, because a real key has one and `sk-learn-is-a-library` does not.
- **JSON stays JSON.** Pictures and ids stay as they are. Where a masked number stands in JSON that is inside of a text, the placeholder
  gets quotes.
- **The agent is told.** A line at the end of the result says how many secrets were masked and that a placeholder is not the
  value.

| | random keys (1,013) | short passwords (1,116) | harmless lines changed, of 1.5 million |
|---|---|---|---|
| the six patterns | 14.1% | 0.0% | 5 |
| sito 1.7.0, then the patterns | 83.2% | 79.7% | 656 |

The author of a test is never neutral. The network of sito has not learned from these projects, and
[its documentation](https://kamilrybacki.github.io/sito/benchmark.html) has the comparison with other scanners.

### 2. A placeholder can't be sent back

An agent that reads a configuration, changes one line and writes it back would replace the real password with `[secret-1a2b]`.
So Guard refuses a call that has a placeholder in its arguments: `outbound-placeholder`. This also counts for HTTP and CLI
tools, because the value may come from an MCP server and go to one of them.

### 3. In arguments, sito only reports

The six patterns still block a call that has a secret in its arguments. What sito finds beyond that is counted and logged with
the name of the server, and the call goes through. Some calls carry a password on purpose, for example to create a credential in another
system. The log shows how many there are before anybody decides to block them.

### 4. A masked result does not mark the session

ADR 0017 wanted an unexpected secret to mark the session as sensitive, even if the result is masked. After that, the agent could not
call any MCP server for an hour. But the agent never saw the secret, and one false alarm would stop its work.
Tools that you list under `sensitive_namespaces` still mark the session.

### 5. When it fails, it is as before

The switch **MCP guard masking** (`mcp_guard.masking`, on by default) is in **Guard → Guard settings**. While it is off, a result
with a secret in one of the six formats is blocked. The same happens for a single result if sito fails or needs more than five seconds, and for all
of them if there is no sito on the `PATH`. The gateway says so in the log at the start, and once a minute while it fails.

## Consequences

- An agent sees more results, and fewer secrets in them.
- **Some harmless strings are masked**, mostly long random ones that look like a key. If a tool needs such a value from the result of another, the
  call is refused with `outbound-placeholder`. Then the switch is the way out until sito leaves the value alone.
- **About one in six random keys and one in five short passwords still get through.** This is a safety net, not permission to give an agent
  access to secrets.
- A server that promises a form for its structured content, such as a number for `password`, gets text in its place. A
  client that checks this refuses the result, which is what blocking did.
- A call that mentions a placeholder in a text, such as an issue with a masked log, is refused as well. The message says how to
  write it instead.
- Guard cannot see what an agent writes without the gateway. In a local file, a placeholder can still replace a password.
- If two keys of an object are the same after masking, one field would be lost. Such a result is blocked.
- `_meta` of a result is not inspected, as before.
