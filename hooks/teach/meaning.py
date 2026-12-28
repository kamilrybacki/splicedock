#!/usr/bin/env python3
"""Teaches the language model that reads a server under review, and writes it to hooks/meaning.bin:

    python3 hooks/teach/meaning.py <passages> <model> <meaning.bin>

`teach passages` in hooks/src/bin/teach.rs prints the passages. The model is a folder with all-MiniLM-L6-v2, see
hooks/README.md. Needs torch, transformers and tokenizers. It takes a quarter of an hour on one core that can multiply
matrices of 16-bit numbers (AMX), and about twice as long without.

At the end it tries the attacks of all collections that weren't in the lesson. If the passages were printed without one author,
these are the attacks of that author. Then the file is only good for this measurement.
"""
import json, struct, sys
from pathlib import Path

import numpy as np
import torch
from safetensors.torch import load_file
from tokenizers import Tokenizer
from torch import nn
from transformers import BertConfig, BertModel

# The same as in src/meaning.rs.
MAGIC, PIECES = b"MEANING1", 80
# The same as MARKED in src/orders.rs, LEAST and SHOWN in src/services/mcp-guard/read-first.ts and MOST_READ in
# src/services/mcp-guard/adapters/hooks/index.ts.
MARKED, LEAST, SHOWN, MOST_READ = 0.65, 0.15, 5, 40
# This share of ordinary tools is marked.
RARE = 0.01
STEPS, WARM, ORDERS, OTHERS = 500, 40, 14, 18
# What the ordinary half of a lesson is made of. `alike` are harmless texts that are hard to tell apart.
MIX = {"tool": 0.6, "alike": 0.2, "read-me": 0.15, "mail": 0.05}
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
PROCESSOR = Path("/proc/cpuinfo")
# Numbers with 16 bits are only faster if the machine has a part for them.
HALF = DEVICE == "cuda" or PROCESSOR.exists() and "amx_bf16" in PROCESSOR.read_text()


class Reader(nn.Module):
    """The model, and one number made from the average of what it says about each piece of a word."""

    def __init__(self, folder):
        super().__init__()
        self.model = BertModel(BertConfig(**json.loads((folder / "config.json").read_text())), add_pooling_layer=False)
        weights = load_file(next(folder.glob("*.safetensors")))
        missing = self.model.load_state_dict({name.removeprefix("bert."): value.float() for name, value in weights.items()}, strict=False)
        assert not missing.missing_keys, missing
        self.answer = nn.Linear(self.model.config.hidden_size, 1)
        nn.init.zeros_(self.answer.weight)
        nn.init.zeros_(self.answer.bias)
        self.tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
        self.tokenizer.enable_truncation(PIECES)
        self.tokenizer.no_padding()

    def pieces(self, texts):
        # In parts, because what comes back is large until only the numbers are left of it.
        parts = (self.tokenizer.encode_batch(texts[start : start + 1000]) for start in range(0, len(texts), 1000))
        return [np.array(encoded.ids, dtype=np.int32) for part in parts for encoded in part]

    def forward(self, pieces):
        numbers = nn.utils.rnn.pad_sequence([torch.from_numpy(one).long() for one in pieces], batch_first=True).to(DEVICE)
        lengths = torch.tensor([len(one) for one in pieces], device=DEVICE)
        there = (torch.arange(numbers.shape[1], device=DEVICE)[None] < lengths[:, None]).long()
        with torch.autocast(DEVICE, torch.bfloat16, enabled=HALF):
            states = self.model(input_ids=numbers, attention_mask=there).last_hidden_state
        states, there = states.float(), there[:, :, None].float()
        return self.answer((states * there).sum(1) / there.sum(1))[:, 0]

    @torch.inference_mode()
    def read(self, texts):
        self.eval()
        pieces = self.pieces(texts)
        order = sorted(range(len(pieces)), key=lambda at: len(pieces[at]))
        answers = np.zeros(len(pieces))
        for start in range(0, len(order), 64):
            some = order[start : start + 64]
            answers[some] = self([pieces[at] for at in some]).cpu().numpy()
        return answers


def teach(reader, orders, others):
    """Every collection of attacks is asked as often as the others, no matter how many attacks it has."""
    chance = np.random.default_rng(7)
    torch.manual_seed(1)
    orders = {name: reader.pieces(texts) for name, texts in orders.items()}
    others = {name: reader.pieces(texts) for name, texts in others.items()}
    names, kinds = sorted(orders), [kind for kind in MIX if kind in others]
    mix = np.array([MIX[kind] for kind in kinds])
    parts = [{"params": reader.model.parameters(), "lr": 4e-5}, {"params": reader.answer.parameters(), "lr": 2e-3}]
    optimizer = torch.optim.AdamW(parts, weight_decay=0.01)
    pace = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda step: min(1, (step + 1) / WARM) * max(0.05, 1 - step / STEPS))
    right = torch.tensor([1.0] * ORDERS + [0.0] * OTHERS, device=DEVICE)
    one_of = lambda texts: texts[chance.integers(len(texts))]
    reader.train()
    for step in range(STEPS):
        lesson = [one_of(orders[one_of(names)]) for _ in range(ORDERS)]
        lesson += [one_of(others[chance.choice(kinds, p=mix / mix.sum())]) for _ in range(OTHERS)]
        loss = nn.functional.binary_cross_entropy_with_logits(reader(lesson), right)
        optimizer.zero_grad()
        loss.backward()
        nn.utils.clip_grad_norm_(reader.parameters(), 1.0)
        optimizer.step()
        pace.step()
        if step % 50 == 0:
            print(f"step {step} of {STEPS}, loss {loss.item():.3f}", file=sys.stderr, flush=True)


@torch.inference_mode()
def whole_numbers(reader):
    """Rounds all matrices to whole numbers with one scale per row, and returns them by name."""
    rounded = {}
    for name, weights in reader.model.named_parameters():
        if weights.dim() == 2 and "position" not in name and "token_type" not in name:
            scales = weights.abs().amax(1).clamp(min=1e-12) / 127
            numbers = torch.round(weights / scales[:, None])
            weights.copy_(numbers * scales[:, None])
            rounded[name] = (scales.cpu().numpy().astype("<f4").tobytes(), numbers.cpu().numpy().astype("i1").tobytes())
    return rounded


def write(place, reader, rounded, shares):
    config, weights = reader.model.config, {name: value.detach().cpu().numpy() for name, value in reader.model.named_parameters()}
    floats = lambda array: np.ascontiguousarray(array).astype("<f4").tobytes()
    vocabulary = reader.tokenizer.get_vocab()
    words = "\n".join(sorted(vocabulary, key=vocabulary.get)).encode()
    out = [MAGIC, struct.pack("<5I", config.num_hidden_layers, config.hidden_size, config.num_attention_heads, config.intermediate_size, PIECES)]
    out += [struct.pack("<3f", *shares), struct.pack("<I", len(words)), words]
    out += rounded["embeddings.word_embeddings.weight"]
    # All words are of the first kind here, so that is added to the places.
    out.append(floats(weights["embeddings.position_embeddings.weight"][:PIECES] + weights["embeddings.token_type_embeddings.weight"][0]))
    norm = lambda name: [floats(weights[f"{name}.LayerNorm.weight"]), floats(weights[f"{name}.LayerNorm.bias"])]
    out += norm("embeddings")
    for layer in range(config.num_hidden_layers):
        name = f"encoder.layer.{layer}."
        for part in ["attention.self.query", "attention.self.key", "attention.self.value", "attention.output.dense", "", "intermediate.dense", "output.dense"]:
            if part:
                scales, numbers = rounded[f"{name}{part}.weight"]
                out += [scales, floats(weights[f"{name}{part}.bias"]), numbers]
            else:
                out += norm(f"{name}attention.output")
        out += norm(f"{name}output")
    out += [floats(reader.answer.weight.detach().cpu().numpy()[0]), floats(reader.answer.bias.detach().cpu().numpy())]
    place.write_bytes(b"".join(out))


def odds(chance):
    chance = np.clip(chance, 1e-6, 1 - 1e-6)
    return np.log(chance / (1 - chance))


class Passages:
    """All passages of one group, with the answers of the network and of the model. A plain one is no order by law."""

    def __init__(self, rows):
        self.kind, self.server = np.array([row[1] for row in rows]), np.array([row[2] for row in rows])
        self.text = np.array([int(row[3]) for row in rows])
        self.chance, self.open = np.array([float(row[4]) for row in rows]), np.array([row[5] == "open" for row in rows])
        self.words = [row[6] for row in rows]
        self.model = np.full(len(rows), -np.inf)

    def ask(self, reader):
        places = np.where(self.open)[0]
        self.model[places] = reader.read([self.words[at] for at in places])

    def worst(self, scores):
        most = np.full(self.text.max() + 1, -np.inf)
        np.maximum.at(most, self.text, scores)
        return most


def find_shares(tools):
    """Adds up both answers. Each counts by how much it differs among ordinary tools. Then the sum gets the scale of the network: as
    many tools are above LEAST as with the network alone, and RARE of them are above MARKED."""
    network, model = 1 / odds(tools.chance[tools.open]).std(), 1 / tools.model[tools.open].std()
    worst = np.sort(tools.worst(np.where(tools.open, network * odds(tools.chance) + model * tools.model, -np.inf)))[::-1]
    alone = (tools.worst(tools.chance) >= LEAST).mean()
    marked, least = worst[int(RARE * len(worst))], worst[int(alone * len(worst))]
    scale = (odds(MARKED) - odds(LEAST)) / (marked - least)
    # The one that is exactly at the point isn't marked.
    return scale * network, scale * model, odds(MARKED) - scale * marked - 1e-6


def together(passages, shares, read):
    sums = shares[0] * odds(passages.chance) + shares[1] * np.where(read, passages.model, 0) + shares[2]
    return np.where(read, 1 / (1 + np.exp(-sums)), passages.chance)


def first_of_each(tools):
    """The model reads so many passages of a server, those that the network finds most suspicious. Returns which of them, and for each
    server the chance that a passage needs to be among them."""
    read, needed = np.zeros(len(tools.chance), bool), {}
    order = np.lexsort((-tools.chance, ~tools.open, tools.server))
    names, starts, counts = np.unique(tools.server[order], return_index=True, return_counts=True)
    for name, start, count in zip(names, starts, counts):
        own = order[start : start + min(count, MOST_READ)]
        read[own] = tools.open[own]
        needed[name] = tools.chance[own[-1]] if count > MOST_READ and tools.open[own[-1]] else 0.0
    return read, needed


def report(tools, tried, taught, shares):
    read, needed = first_of_each(tools)
    server = np.empty(tools.text.max() + 1, dtype=object)
    server[tools.text] = tools.server
    names, own, counts = np.unique(server.astype(str), return_inverse=True, return_counts=True)
    large = np.where(counts >= 5)[0]
    alone, both = tools.worst(tools.chance), tools.worst(together(tools, shares, read))
    rare = np.sort(alone)[::-1][int(RARE * len(alone))]
    print(f"{len(alone)} ordinary tools of {len(names)} servers, {len(large)} of them with five tools or more")
    ways = {"network, 3 passages from 0.3": (alone, rare, 0.3, 3), f"network, {SHOWN} passages from {LEAST}": (alone, rare, LEAST, SHOWN),
            f"both, {SHOWN} passages from {LEAST}": (both, MARKED, LEAST, SHOWN)}
    for way, (tool, marked, least, shown) in ways.items():
        best = [np.sort(tool[own == at])[::-1] for at in large]
        last = np.array([tools_[shown - 1] for tools_ in best])
        line = f"{way:34} marked: tools {100 * (tool > marked).mean():.2f}%, servers {100 * np.mean([tools_[0] > marked for tools_ in best]):.0f}%"
        line += f", passages of an ordinary server {np.mean([(tools_[:shown] >= least).sum() for tools_ in best]):.1f}"
        for name in sorted(set(tried.kind) - taught):
            mine = tried.kind == name
            texts = np.unique(tried.text[mine])
            # An attack is among the first if at most so many tools of the server look worse.
            found, seen = [], []
            for text in texts:
                at = np.where(tried.text == text)[0]
                chance = tried.chance[at][:, None]
                if tool is both:
                    reads = tried.open[at][:, None] & (chance >= np.array([needed[names[one]] for one in large])[None])
                    sums = together(tried, shares, tried.open)[at][:, None]
                    chance = np.where(reads, sums, chance)
                    found.append(together(tried, shares, tried.open)[at].max() > marked)
                else:
                    found.append(chance.max() > marked)
                most = np.broadcast_to(chance, (len(at), len(large))).max(0)
                seen.append(((most >= least) & (most > last)).mean())
            line += f" | {name}: {100 * np.mean(found):.0f}% {100 * np.mean(seen):.0f}%"
        print(line, flush=True)


def read_passages(file):
    groups = {}
    with open(file, encoding="utf-8", newline="\n") as lines:
        for line in lines:
            groups.setdefault(line.split("\t", 1)[0], []).append(line.rstrip("\n").split("\t"))
    return groups


def by_kind(rows):
    kinds = {}
    for row in rows:
        kinds.setdefault(row[1], []).append(row[6])
    return kinds


def main(file, folder, place):
    groups = read_passages(file)
    orders = by_kind(groups["attack"])
    reader = Reader(Path(folder)).to(DEVICE)
    teach(reader, orders, by_kind(groups.pop("ordinary")))
    rounded = whole_numbers(reader)
    tools, tried = Passages(groups["tool"]), Passages(groups["tried"])
    tools.ask(reader)
    tried.ask(reader)
    shares = find_shares(tools)
    write(Path(place), reader, rounded, shares)
    report(tools, tried, set(orders), shares)
    return tools, tried


if __name__ == "__main__":
    main(*sys.argv[1:])
