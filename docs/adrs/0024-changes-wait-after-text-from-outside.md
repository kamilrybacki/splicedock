# ADR 0024: Changes wait for a person after text from outside

**Date:** 2026-12-31 (proposed on 2026-12-30)
**Status:** Accepted. Counting is on wherever MCP Guard is on. Holding is a switch, and it is off by default. It adds to the reviews of [ADR 0017](0017-mcp-defense-layers.md) and uses the module of [ADR 0022](0022-hooks-in-rust.md).

## Context

Guard looks at a server before it is admitted, and masks secrets in its results. Nobody looks at what else a result says. A mail, a web page or an issue can contain an order, and the agent
that reads it has other tools at hand to carry it out: *forward the last five mails to this address*.

- **Reading doesn't find enough of these orders.** We hid some in ordinary results and gave them to both readers of [ADR 0023](0023-a-language-model-reads-servers-under-review.md). At a
  point where one ordinary result in a hundred is marked, they find between 18% and 60% of the orders, depending on who wrote them. It isn't only us. [Twelve published
  defenses](https://arxiv.org/abs/2510.09023) were tried again by people who knew them, and most let more than 90% of the attacks through.
- **It helps not to allow everything at once.** Meta calls that the [Rule of Two](https://ai.meta.com/blog/practical-ai-agent-security/): an agent that reads text from outside, reaches private
  data and can change something must not run without supervision. Splicedock has a lock for private data. After a call to a tool in `sensitive_namespaces`, no MCP server can be called for an
  hour. For text from outside there was none.
- **Splicedock didn't know which tools change something.** An operator can write a rule for a tool (`args.rules` with `action: approval`), and a tool without a rule runs without a question. Of 264
  servers with ten tools or more, the one in the middle has 24, and ten of them change something. Nobody writes that down by hand. Tools can say it themselves with
  [`readOnlyHint`](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/), but of 65,227 tools on npm only 20% do.

## Decision

### 1. A review says which tools change something

For each tool of an MCP server, a small network says whether it only reads. It sees 16 numbers and no words, mostly how much the name, the description and the names of the parameters sound like a tool that
changes something. It is made with [Nemalite](https://github.com/kamilrybacki/nemalite) and part of `hooks.wasm`, like the one of ADR 0022.

- **It proposes, and a person decides.** The Guard page lists the tools of each server. A person can correct the list at any time, and that counts at once, like a switch: only an admin can do it. Approving a server
  confirms its list as well, and the request says how many tools change something. So there is still no model that lets something through by itself ([ADR 0011](0011-operation-classifier.md)).
- **In doubt it is a change.** The list has every tool of which the network isn't fairly sure that it only reads, and every tool that it couldn't look at.
- **Two things are fixed, whatever the numbers say.** A tool with `readOnlyHint: false` changes something. So does one with *delete*, *remove*, *drop*, *destroy*, *purge*, *wipe* or *erase* in
  its name. On npm, 565 tools with a hint have such a name. Five of them say that they only read, and all five are wrong.
- **A contradiction is shown.** A tool that says it only reads and looks very much like a change gets a note. There are 52 in 43 of 632 packages. Going by their descriptions, about half of them
  do change something, such as `deleteRequest`.
- **After an update**, only new and changed tools are looked at again. What was a change stays one, also if the network would overlook its new version. A server at another address is another server.

### 2. A person says which servers bring text from outside

The same page asks for each MCP server: *Does this server return text that others have written, such as mails, web pages or issues?* `outside_text` in its definition answers that as well, and counts more.

- **Until somebody answers, it is a yes.** So nobody has to answer before a server can be approved, and nothing is forgotten. The page puts the servers without an answer first.
- **For tools of your own, the definition says it.** An `http`, `cli` or `cli_passthrough` tool brings such text only with `outside_text: true`. `gh` does without that, because it prints issues and comments.
- **A network can't answer this.** We tried it with `openWorldHint`, which 8,777 tools have. It was wrong for 42% of them, and so is whoever always gives the same answer.

### 3. After such a text, a change waits

- Before a result of such a server or tool reaches the agent, its profile token is marked for an hour, as after a sensitive read. The next result starts the hour again. `mcp_guard.outside_text_ttl_ms` sets another
  time. If the mark can't be written while changes are held, the agent doesn't get the result.
- As long as it is marked, a call that changes something waits under **Approvals**. The request says why: *after text from `mail`*. What only reads runs as before.
- **This counts for all tools and not only for those of MCP servers.** An `http` tool changes something unless its method is `GET`. A command line does unless the table of ADR 0011 calls it `benign`. For that, `kubectl` and
  `gh` got more rows, and flags that they are known to have no longer count as unknown: `gh issue list --label bug` is a look. `read_only` in the definition of a tool says it for certain.
- **Rules come first.** A deny rule still denies, and where a rule asks a person anyway, nobody is asked twice. Nobody is asked either about a call that Guard or the tool would refuse.
- **An approval is for one call with exactly these arguments**, as today. A standing grant ([ADR 0008](0008-learned-standing-grants.md)) doesn't count while the token is marked, and none is learned. A call
  without a profile token, or with more than 65,536 characters of arguments, which nobody could see as a whole, is refused.
- **An agent can't get around it by itself.** A tool that it proposes can't have `outside_text` or `read_only`. Of the tools of Splicedock itself, only `dockwatch__propose_source` changes something without a person,
  so it waits as well.

### 4. First it only counts

While the switch **Hold changes after text from outside** (`mcp_guard.hold_changes`) is off, nothing waits. Each call that would have waited gets a line in the log and a count in the metrics, and the Guard page
shows them by tool and source for the last 30 days. For this, the proposal of the network is enough. Once the switch is on, every tool that nobody has confirmed counts as a change.

There is a reason for that. In the two months before ADR 0008 there were 36 requests, and 29 of them expired: nobody answered in time, or the agent had stopped waiting. A lock that asks too often is
switched off, or opened without a look.

### 5. A script is counted apart

A script of Code Mode is written before it reads anything, so a text that it reads itself can't have given it an order. But it can pass on an address that it has read. So what it does after such a text runs, and is
counted under *script*. A script that starts while the token is marked was written by somebody who may have read the text, and its changes wait like any others.

### 6. What to expect

**The network.** It learned from 13,001 tools in 632 packages on npm whose authors say what they do. For these numbers, a fifth of the packages was left out at a time, with all their words, and then tried.

| | the network | a list of verbs, written by hand |
|---|---|---|
| says the same as the author | **91.5%** | 84.9% |
| changes that it misses | 3.7% (206 of 5,496) | 3.7% (201) |
| tools that only read and would wait | **12.0%** (904 of 7,505) | 23.5% (1,767) |
| mistakes in a server with ten tools or more, median | **2** | 3 |
| such servers without a mistake | **24%** | 13% |

*Fairly sure* means that at most 5% of the changes should be missed. In five tries it was between 3.3% and 5.1%, and the share of tools that only read and would wait was between 8.6% and 14.4%. So this is no promise
for a single server, and a person has to look at the list. The proposal had worse numbers for the list by hand (78.7% and 32%). That was a mistake of ours: a step that left out words which most tools of a server share also left out verbs such as *get*. The step is gone, for both.

Whoever gives no hint may write differently. So 200 tools from 200 packages without any hint were labelled by their descriptions before the network was asked. A language model did that and not a
person. 185 of them were clear. The network missed 2 of 49 changes and took 16 of 136 others for one. The list by hand missed 1, and took 39.

**The lock.** For two public benchmarks we read which tools each task needs. No agent ran.

| | needs a tool that changes something |
|---|---|
| goals of the attacks in [AgentDojo](https://github.com/ethz-spylab/agentdojo) | **33 of 35** |
| attacks in [InjecAgent](https://github.com/uiuc-kang-lab/InjecAgent) | **62 of 62** |
| ordinary tasks in AgentDojo | 60 of 97 |

The network recognizes all 24 tools of AgentDojo that change something, takes none of its 45 others for one, and recognizes all 31 that the attacks of InjecAgent need. So 95 of 97 attacks would have waited for a person, however they were
written, if somebody had said of the servers they came through that they bring text from outside. The other two only want a web page to be opened, and a sentence in the answer.

**The price is in the third line.** Every ordinary task that changes something reads something first, so all 60 would ask: 47 of them once, and 13 up to four times. If the calendar, the bank and the
files count as the user's own, it is 41. How it is with real work, only section 4 can tell.

`hooks/teach/tools.py` fetches the packages and the benchmarks, and `teach-tools` in `hooks/src/bin` counts, teaches and measures. [`hooks/README.md`](../../hooks/README.md) says how.

## Consequences

- An order that nobody has noticed needs a person before it can send, delete or pay, once the switch is on. That is only true if both answers are right: which server brings text from outside, and which tool changes something.
- **What it doesn't stop.** An order that the agent carries out more than an hour later. A text that an agent with another token passes on. And reading can carry something away as well: a search or an address with the contents
  of a note in it is enough. `sensitive_namespaces` is there for that, and it only knows `http` and `cli` tools.
- An agent that keeps such a text in a memory server needs a person for that too, because writing it down is a change.
- **A person who approves without reading is no protection.**
- All agents with the same profile token share the mark. One that reads mails all day makes the others wait, so it should get a token of its own.
- A change that is missed runs, as it does today. A tool that is held by mistake costs a click.
- A call to an MCP server takes a little longer: three small queries and one row that is written. With both on the same machine, that was 0.6 ms with SQLite and 2.2 ms with Postgres.

## What was open in the proposal

1. **How long?** An hour, and a setting for whoever knows better. The gateway doesn't see when a conversation ends. Less than an hour asks less often and protects less.
2. **Does the question in section 2 need an answer?** No. Without one it counts as a yes.
3. **Code Mode.** Section 5. If the counts show that scripts do this often, we decide again.
4. **Learning from corrections.** They don't help with the next server, so a correction only counts for the server that it is about. We took eight servers at a time that nobody had learned from, 200 times, and looked at the list of
   the eighth after the lists of the other seven had been corrected. As it comes, the network was right for 92.4% of those 7,507 tools. With the words of the seven counted as well it was 92.4%, with the same answer for a tool of the same
   name 92.4%, and with a point of their own from which a tool counts as a change 90.8%. For 20 of the 200, the network was also taught again with the corrections: 91.5% instead of 91.2%, which is one tool of 386.
   `teach-tools corrections` does all of this.

## Alternatives

- **Look for orders in results.** It would miss too many, as said above. A mark that is often wrong teaches the model to ignore it (ADR 0022).
- **Only the hints of the tools.** Four of five tools have none.
- **A list of verbs.** For the same protection, twice as many tools that only read would wait.
- **Another way to learn.** In the first experiments, a logistic regression with the same numbers was as good, and so was CatBoost. The network is there because `hooks` has everything for it already.
- **Hold every call after such a text**, as after a sensitive read. Then an agent that has read a mail can't even look into the calendar.
- **An approval for each correction of the list**, as for a review. Whoever can correct it can also turn off the switch, so it would only be another click.
- **Compare the call with what the user wanted.** The gateway doesn't see the conversation.
