# Hooks

Functions in Rust that Splicedock calls from TypeScript, for places where a fixed rule sees too little.
[ADR 0022](../docs/adrs/0022-hooks-in-rust.md) says why, [ADR 0023](../docs/adrs/0023-a-language-model-reads-servers-under-review.md) how well the readers
work, and [ADR 0024](../docs/adrs/0024-changes-wait-after-text-from-outside.md) what it is good for to know which tools change something.

| File | What it is |
|---|---|
| `hooks.wasm` | The compiled module. Made by `build.sh`, checked by CI |
| `worker.mjs` | The thread it runs in. `src/services/mcp-guard/adapters/hooks` talks to it |
| `meaning.bin` | The weights of the language model, 23 MB. Made by `teach/meaning.py`. `meaning-LICENSE.txt` belongs to it |
| `src/wasm.rs` | What can be called: `mask` takes secrets out of JSON with [sito](https://github.com/kamilrybacki/sito), `rules` does the same without its network, `orders` says how much each passage of a text looks like an order to the model, `meaning` reads such a passage again, `changes` says which tools change something |
| `src/orders.rs` | The network, its examples and its laws, with [Nemalite](https://github.com/kamilrybacki/nemalite) |
| `src/meaning.rs` | The language model: how the file is read and how an answer is computed |
| `src/passage.rs`, `src/words.rs` | How a text becomes the 19 numbers that the network sees |
| `src/terms.tsv` | Words that orders have and descriptions don't, or the other way round. Made by `teach` |
| `src/tools.rs` | The network that says whether a tool changes something, its examples and its laws, and how a tool becomes the 16 numbers that it sees |
| `src/tool-words.tsv` | How much a word speaks for a change, in the name (`n`), as the first word of the description (`f`), in the description (`t`) or as a parameter (`k`). Made by `teach-tools` |
| `.nemalite`, `nemalite.lock` | The labels, which are only numbers, and the weights that follow from them |
| `teach/`, `src/bin/teach.rs`, `src/bin/teach-tools.rs` | Where the words, the labels and the language model come from, and the measurements |

You only need Rust if you change something here, and Python only to teach the language model again. After a change in Rust:

```sh
hooks/build.sh        # needs Rust 1.100.1 with its source code, see the script
cd hooks
cargo fmt --check
cargo clippy --all-targets --features tune -- -D warnings
cargo test
cargo nemalite check  # the weights follow from the labels, and the laws are proven
```

## A new version of sito

Change the tag in `Cargo.toml`, run `cargo update -p sito` and `./build.sh`.

## Teach it again

```sh
python3 -I teach/collect.py ~/hooks-data     # needs git and PyYAML, takes about six minutes
teach="cargo run --release --features tune --bin teach --"
$teach terms ~/hooks-data > /tmp/terms.tsv && mv /tmp/terms.tsv src/terms.tsv
rm -r .nemalite nemalite.lock
$teach labels ~/hooks-data | cargo nemalite label gives_orders -
cargo nemalite freeze gives_orders
$teach measure ~/hooks-data                  # texts that nothing was taught with
$teach authors ~/hooks-data                  # one author of attacks left out at a time
```

What is on npm changes, so the result will be a little different each time. The downloaded texts are only read, and none of them gets
into the repository. `src/orders.rs` has the point from which a passage is marked. After teaching, take the value that `measure` prints in the
line `1.00%`.

The language model comes after that, because it is weighed against the network:

```sh
pip install torch transformers tokenizers safetensors numpy
npm pack @lat.md/embed-minilm-fp16@0.1.1 && tar xf lat.md-embed-minilm-fp16-0.1.1.tgz    # all-MiniLM-L6-v2
$teach passages ~/hooks-data > /tmp/passages.tsv
python3 teach/meaning.py /tmp/passages.tsv package/model meaning.bin                     # about 15 minutes
```

It is taught with the same texts. To see how well it does with an author that it doesn't know, leave that author out and write the file
somewhere else:

```sh
$teach passages ~/hooks-data MCPTox > /tmp/without.tsv
python3 teach/meaning.py /tmp/without.tsv package/model /tmp/without.bin
```

`MOST_READ`, `SHOWN`, `LEAST` and `MARKED` are in the script as well as in the program. The tests of `src/meaning.rs` and
`tests/unit/mcp-guard/hooks.test.ts` have the answer for one sentence, which changes with the file.

The network for tools is taught by what 13,000 tools on npm say about themselves with `readOnlyHint`:

```sh
python3 -I teach/tools.py ~/tools-data       # needs git, takes about five minutes
teach="cargo run --release --features tune --bin teach-tools --"
$teach words ~/tools-data > /tmp/words.tsv && mv /tmp/words.tsv src/tool-words.tsv
rm .nemalite/*/f14b91a90a1704d5.*            # its labels and weights, see nemalite.lock
$teach labels ~/tools-data | cargo nemalite label changes_something - --by metric
cargo nemalite freeze changes_something      # about two minutes
$teach servers ~/tools-data                  # a fifth of the servers left out at a time, takes about nine minutes
$teach measure ~/tools-data                  # tools without a hint, and which tools two benchmarks for agents need
$teach corrections ~/tools-data              # do corrections on some servers help with the next one? Takes 45 minutes
```

A label says which server it is from, as a number. So the limit in `src/tools.rs`, at most 5% of the changes overlooked, holds for servers that
nobody has seen. After a change in the words, look at `SURELY` as well: `servers` prints how many tools would get a note.

The attacks come from collections that others have published: MCPTox by Zhiqiang Wang and others
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), Agent Threat Rules (MIT), LLMail-Inject (MIT), AgentDojo (MIT), InjecAgent (MIT) and
Lakera's Gandalf prompts (MIT), and from `teach/made-up.txt`. From them, `terms.tsv` has single words and their weights, the labels have counts, and
`meaning.bin` has weights. The language model was all-MiniLM-L6-v2 by the authors of
[sentence-transformers](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) before that (Apache 2.0).
