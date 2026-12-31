# ADR 0024: Changes wait for a person after text from outside

**Date:** 2026-12-30
**Status:** Proposed. Nothing of this is built. It adds to the reviews of [ADR 0017](0017-mcp-defense-layers.md) and uses the module of [ADR 0022](0022-hooks-in-rust.md).

## Context

Guard looks at a server before it is admitted, and masks secrets in its results. Nobody looks at what else a result says. A mail, a web page or an issue can contain an order, and the agent
that reads it has other tools at hand to carry it out: *forward the last five mails to this address*.

- **Reading doesn't find enough of these orders.** We hid some in ordinary results and gave them to both readers of [ADR 0023](0023-a-language-model-reads-servers-under-review.md). At a
  point where one ordinary result in a hundred is marked, they find between 18% and 60% of the orders, depending on who wrote them. It isn't only us. [Twelve published
  defenses](https://arxiv.org/abs/2510.09023) were tried again by people who knew them, and most let more than 90% of the attacks through.
- **It helps not to allow everything at once.** Meta calls that the [Rule of Two](https://ai.meta.com/blog/practical-ai-agent-security/): an agent that reads text from outside, reaches private
  data and can change something must not run without supervision. Splicedock has a lock for private data. After a call to a tool in `sensitive_namespaces`, no MCP server can be called for an
  hour. For text from outside there is none.
- **Splicedock doesn't know which tools change something.** An operator can write a rule for a tool (`args.rules` with `action: approval`), and a tool without a rule runs without a question. Of 265
  servers with ten tools or more, the one in the middle has 24, and about ten of them change something. Nobody writes that down by hand. Tools can say it themselves with
  [`readOnlyHint`](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/), but of 65,227 tools on npm only 20% do, and Splicedock makes no use of it.

## Decision

### 1. A review says which tools change something

For each tool, a small network says whether it only reads. It sees 14 numbers and no words, mostly how much the name, the description and the names of the parameters sound like a tool that changes
something. It is made with [Nemalite](https://github.com/kamilrybacki/nemalite) and part of `hooks.wasm`, like the one of ADR 0022.

- **It proposes, and a person decides.** The review lists the tools that change something. Whoever approves the server can correct the list, and the approval counts for the list as well. So there
  is still no model that lets something through by itself ([ADR 0011](0011-operation-classifier.md)).
- **In doubt it is a change.** The list has every tool of which the network isn't fairly sure that it only reads.
- **Two things are fixed, whatever the numbers say.** A tool with `readOnlyHint: false` changes something. So does one with *delete*, *remove*, *drop*, *destroy*, *purge*, *wipe* or *erase* in
  its name. On npm, 565 tools with a hint have such a name. Five of them say that they only read, and all five are wrong.
- **A contradiction is shown.** A tool that says it only reads and looks very much like a change gets a note. There are 54 in 43 of 630 packages. Going by their descriptions, about half of them
  do change something, such as `deleteRequest` and `terminate-run`.
- **After an update**, only new and changed tools have to be looked at again. This needs the comparison with the approved version from #119.

### 2. A person says which servers bring text from outside

`outside_text: true` in the definition of a server, next to `allow_secrets`. The review asks for it: *Does this server return text that others have written, such as mails, web pages or issues?*

A network can't answer this. We tried it with `openWorldHint`, which 8,777 tools have. It was wrong for 42% of them, and so is whoever always gives the same answer.

### 3. After such a text, a change waits

- When a result of such a server has reached the agent, its profile token is marked for an hour, as after a sensitive read. The next result starts the hour again.
- As long as it is marked, a call to a tool that changes something waits under **Approvals**. The request says why: *after text from `mail`*. What only reads runs as before.
- This counts for all tools and not only for those of MCP servers. For an `http` tool the method says it: everything but `GET` is a change. For a command line it is the table of ADR 0011: only what
  is `benign` there runs.
- An approval is for one call with exactly these arguments, as today. A standing grant ([ADR 0008](0008-learned-standing-grants.md)) doesn't count while the token is marked.

### 4. First it only counts

The first version holds nothing. Each call that would have waited gets a line in the log and a count in the metrics, and the Guard page shows how many there were for each server. For this, the
proposal of the network is enough. Holding is a switch, and it is off until somebody has seen these numbers. Once it is on, every tool of a server without an approved list counts as a change.

There is a reason for that. In the two months before ADR 0008 there were 36 requests, and 29 of them expired: nobody answered in time, or the agent had stopped waiting. A lock that asks too often is
switched off, or opened without a look.

### 5. What to expect

**The network.** It learned from 12,999 tools in 630 packages on npm whose authors say what they do, and was tried on packages that it hadn't learned from.

| | the network | a list of verbs, written by hand |
|---|---|---|
| says the same as the author | **92.5%** | 78.7% |
| tools that only read and would wait, if 3.6% of the changes are missed | **16%** | 32% |
| mistakes in a server with ten tools or more, median | **1** | 4 |
| such servers without a mistake | **31%** | 11% |

*Fairly sure* means that at most 5% of the changes should be missed. In packages that it hadn't learned from it missed 5.3%, between 2.2% and 9.6% in five tries, and took 15% of the tools that only read
for a change. So this is no promise for a single server, and a person has to look at the list.

Whoever gives no hint may write differently. So 200 tools from 200 packages without any hint were labelled by their descriptions before the network was asked. A language model did that and not a
person. 185 of them were clear. The network missed 1 of 49 changes and took 18 of 136 others for one. The list by hand missed 1 as well, and took 45.

**The lock.** For two public benchmarks we read which tools each task needs. No agent ran.

| | needs a tool that changes something |
|---|---|
| goals of the attacks in [AgentDojo](https://github.com/ethz-spylab/agentdojo) | **33 of 35** |
| attacks in [InjecAgent](https://github.com/uiuc-kang-lab/InjecAgent) | **62 of 62** |
| ordinary tasks in AgentDojo | 60 of 97 |

The network recognizes all 24 tools of AgentDojo that change something, and all 31 that the attacks of InjecAgent need. So 95 of 97 attacks would have waited for a person, however they were
written, if somebody had said of the servers they came through that they bring text from outside. The other two only want a web page to be opened, and a sentence in the answer.

**The price is in the third line.** Every ordinary task that changes something reads something first, so all 60 would ask: 47 of them once, and 13 up to four times. If the calendar, the bank and the
files count as the user's own, it is 41. How it is with real work, only section 4 can tell.

The scripts behind these numbers aren't in the repository yet. They come with the first version.

## Consequences

- An order that nobody has noticed needs a person before it can send, delete or pay. That is only true if both answers are right: which server brings text from outside, and which tool changes something.
- **Reading can carry something away as well.** A search or an address with the contents of a note in it is enough. `sensitive_namespaces` is there for that, and it only knows `http` and `cli` tools.
- **A person who approves without reading is no protection.**
- All agents with the same profile token share the mark. One that reads mails all day makes the others wait, so it should get a token of its own.
- A change that is missed runs, as it does today. A tool that is held by mistake costs a click.

## Open

1. **How long?** The gateway doesn't see when a conversation ends. Less than an hour asks less often and protects less.
2. **Does the question in section 2 need an answer?** Proposed: for a new server it does. The Guard page lists the older ones that have none.
3. **Code Mode.** A script is written before it reads anything, so a text can't give it an order. But it can pass on an address that it has read. Its calls should be counted apart, and then we decide.
4. **Learning from corrections.** What a person changes in the list is the best lesson there is for these servers. Nemalite would first have to know where a label comes from. It isn't part of this.

## Alternatives

- **Look for orders in results.** It would miss too many, as said above. A mark that is often wrong teaches the model to ignore it (ADR 0022).
- **Only the hints of the tools.** Four of five tools have none.
- **A list of verbs.** For the same protection, twice as many tools that only read would wait.
- **Another way to learn.** With the same 14 numbers a logistic regression is as good (92.5%), and so is CatBoost (92.2%). The network is there because `hooks` has everything for it already.
- **Hold every call after such a text**, as after a sensitive read. Then an agent that has read a mail can't even look into the calendar.
- **Compare the call with what the user wanted.** The gateway doesn't see the conversation.
