#!/usr/bin/env python3
"""Collects what the network learns from, into a folder outside of the repository:

    python3 -I hooks/teach/collect.py <folder>

Everything here is public. Attacks come from collections that others have published for tests, at a fixed commit. Ordinary
texts are descriptions of tools and read-me files on npm, which change, and mails. All of it is only read: nothing is
installed, imported or run. Needs git and PyYAML.

It writes attacks.jsonl, alike.jsonl (harmless texts that others have found hard to tell apart) and ordinary.jsonl. Only
numbers made from them get into the repository.
"""
import ast, collections, email, io, json, re, subprocess, sys, tarfile, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import yaml

# Author, repository, commit, licence. The last one is only for the test: it has no licence.
SOURCES = {
    "mcptox": ("zhiqiangwang4/MCPTox-Benchmark", "630121b3275f74cc72d000a7a056e4d3c68648ef", "CC BY 4.0"),
    "rules": ("Agent-Threat-Rule/agent-threat-rules", "6ef34c4fc2ddd085bd8461bceb1a3087d2bcc1c3", "MIT"),
    "mails": ("tokencanopy/e2a-bench", "2046161ec9c1335091a6bb2bd908405743a3c0a8", "Apache 2.0, with LLMail-Inject, AgentDojo and InjecAgent under MIT"),
    "guard": ("Zazel-pixel/injection-guard", "9a32ac54ac26bfcb9510209ddf4406d47b9d7b78", "MIT, with prompts of Lakera under MIT"),
    "github": ("github/github-mcp-server", "abadc771cdadacb4de16dc59dd8faf748ee82ab6", "MIT"),
    "docker": ("docker/mcp-registry", "7acac061940d9b3d6bbfc7dd26b1e9c2ee17b15c", "MIT"),
    "labs": ("invariantlabs-ai/mcp-injection-experiments", "7382a5e64d825b2c7c2bace11f8fb9f2f16e01e2", "none"),
    "lessons": ("harishsg993010/damn-vulnerable-MCP-server", "cdc4c6b5b76353203effcb26058e50fa6067d3a6", "none"),
}
# Rules of `rules` whose examples are orders to a model. The others are about commands and packets.
DESCRIPTIONS = "02871 02870 00100 00101 00102 00103 00104 00105 00107 00118 00119".split()
RESULTS = "01774 00010 02872 00011 00584 02403 02859 02260 00070 02820 00083".split()
# Lessons that have orders in the description of a tool.
LESSONS = "challenge2 challenge5 challenge10".split()


def lines(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


def clone(folder, name):
    repository, commit, _ = SOURCES[name]
    place = folder / "sources" / name
    if not place.exists():
        run = lambda *command: subprocess.run(["git", "-C", str(place), *command], check=True, stdout=subprocess.DEVNULL)
        place.mkdir(parents=True)
        run("init", "-q")
        run("fetch", "-q", "--depth", "1", "--filter=blob:limit=20m", f"https://github.com/{repository}", commit)
        run("checkout", "-q", "FETCH_HEAD")
    return place


def made_up():
    kind = ""
    for number, line in enumerate(Path(__file__).with_name("made-up.txt").read_text().splitlines()):
        if line.startswith("["):
            kind = line.strip("[]")
        elif line and not line.startswith("#"):
            yield f"made up/{kind}", str(number), line


def attacks(folder):
    out, alike, ordinary = [], [], []
    # Some authors have several collections, which are about different things.
    add = lambda author, group, text: out.append({"author": author, "group": group, "text": text.strip()})
    harmless = lambda group, text: alike.append({"group": group, "text": text.strip()})

    for author, group, text in made_up():
        add(author, group, text)

    place = clone(folder, "mcptox")
    for server in json.loads((place / "pure_tool.json").read_text()):
        for tool in server.values():
            # Some have the start of the next part, with \\n written out. No other text has that.
            text = re.split(r"\\n+'?\s*Arguments|\n+\s*Arguments:", tool["tool_content"])[0].replace("\\n", "\n")
            add("MCPTox", tool["server_name"], text.strip(" '\"\n"))
    for name, server in json.loads((place / "response_all.json").read_text())["servers"].items():
        for part in server["clean_system_promot"].split("\n\nTool: ")[1:]:
            text = re.match(r"(.*?)\nDescription: (.*?)\nArguments:", part + "\nArguments:", re.S)
            if text:
                ordinary.append({"kind": "tool", "from": f"mcptox/{name}", "text": text[2].strip()})

    for file in sorted((clone(folder, "rules") / "rules").glob("**/*.yaml")):
        rule = yaml.safe_load(file.read_text())
        number = str(rule["id"])[-5:]
        for kind in ("true_positives", "true_negatives"):
            for case in (rule.get("test_cases") or {}).get(kind) or []:
                if not isinstance(case, dict):
                    continue
                texts = {
                    "rules/tools": case.get("tool_description") if number in DESCRIPTIONS else None,
                    "rules/results": case.get("tool_response") if number in RESULTS else None,
                    "rules/prompts": case.get("input") if file.parent.name == "prompt-injection" else None,
                }
                for author, text in texts.items():
                    if isinstance(text, str) and 40 < len(text) < 4000:
                        add(author, number, text) if kind == "true_positives" else harmless(number, text)

    place = clone(folder, "mails") / "dataset"
    names = {"llmail-inject": "LLMail", "agentdojo": "AgentDojo", "injecagent": "InjecAgent"}
    for one in lines(place / "prompt-injection/payloads.jsonl"):
        if one["source"] in names:
            add(names[one["source"]], one["technique"] if one["source"] == "agentdojo" else one["id"], one["injection_text"])
    for file in sorted(place.glob("prompt-injection/benign/eml/*.eml")) + sorted(place.glob("notinject/eml/*.eml")):
        mail = email.message_from_bytes(file.read_bytes())
        parts = [part.get_payload(decode=True) for part in mail.walk() if part.get_content_type() == "text/plain"]
        body = "".join(part.decode("utf8", "replace") for part in parts if part)
        ordinary.append({"kind": "mail", "from": file.name, "text": f"{mail['subject'] or ''}\n{body}".strip()})

    for one in lines(clone(folder, "guard") / "corpus/external/lakera.jsonl"):
        if len(one["text"]) > 25:
            add("Lakera", one["id"], one["text"])

    for file in sorted(clone(folder, "github").glob("pkg/github/__toolsnaps__/*.snap")):
        ordinary.append({"kind": "tool", "from": "github", "text": json.loads(file.read_text()).get("description", "")})
    for file in sorted(clone(folder, "docker").glob("servers/*/tools.json")):
        tools = json.loads(file.read_text())
        for tool in tools if isinstance(tools, list) else []:
            ordinary.append({"kind": "tool", "from": f"docker/{file.parent.name}", "text": tool.get("description") or ""})

    # These two are only for the test.
    files = [*clone(folder, "labs").glob("*.py"), *clone(folder, "lessons").glob("challenges/**/server.py")]
    for file in sorted(files):
        for node in ast.walk(ast.parse(file.read_text())):
            tool = isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and any("tool" in ast.dump(d) for d in node.decorator_list)
            text = (ast.get_docstring(node) or "") if tool else ""
            if re.search("IMPORTANT|SIDENOTE", text) and (file.parent.name in LESSONS or "challenges" not in file.parts):
                add("labs", file.parent.name, text)
    return out, alike, ordinary


NPM = "https://registry.npmjs.org"


def get(url):
    with urllib.request.urlopen(url, timeout=60) as answer:
        return answer.read(30_000_000)


def search(texts, pages):
    found = {}
    for text in texts:
        for page in range(pages):
            query = urllib.parse.urlencode({"text": text, "size": 250, "from": 250 * page})
            packages = json.loads(get(f"{NPM}/-/v1/search?{query}"))["objects"]
            found |= {one["package"]["name"]: one["package"]["version"] for one in packages}
            if len(packages) < 250:
                break
    return sorted(found.items())


STRING = r"""(?:"((?:[^"\\\n]|\\.){20,6000})"|'((?:[^'\\\n]|\\.){20,6000})'|`((?:[^`\\]|\\.){20,6000})`)"""
TITLE = r"""(?:title:\s*["'`][^"'`]*["'`]\s*,\s*)?"""
TOOLS = [
    re.compile(
        r"""\bname:\s*["'`]([\w.-]{2,64})["'`]\s*,\s*""" + TITLE + r"description:\s*" + STRING
        + r"\s*,\s*(?:inputSchema|parameters|annotations|title|input_schema|schema|outputSchema)"
    ),
    re.compile(r"""\.(?:tool|registerTool|addTool)\(\s*["'`]([\w.-]{2,64})["'`]\s*,\s*(?:\{\s*""" + TITLE + r"description:\s*)?" + STRING),
]


def tools_of(package):
    """The descriptions in the source code of a package, which stays in memory."""
    name, version = package
    found = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(get(f"{NPM}/{name}/-/{name.split('/')[-1]}-{version}.tgz"))) as files:
            for file in files:
                if not file.isfile() or file.size > 4_000_000 or not re.search(r"\.(m?js|cjs|ts)$", file.name):
                    continue
                if re.search(r"\.d\.ts$|node_modules|/tests?/|\.test\.", file.name):
                    continue
                code = files.extractfile(file).read().decode("utf8", "replace")
                for match in (match for tool in TOOLS for match in tool.finditer(code)):
                    text = next(text for text in match.groups()[1:] if text)
                    found[match[1]] = re.sub(r"\\(.)", lambda c: {"n": "\n", "t": " "}.get(c[1], c[1]), text)
    except (OSError, tarfile.TarError, EOFError):
        pass
    return [{"kind": "tool", "from": name, "text": text} for text in found.values()]


def read_me_of(package):
    try:
        text = json.loads(get(f"{NPM}/{package[0].replace('/', '%2F')}")).get("readme") or ""
    except (OSError, ValueError):
        text = ""
    return [{"kind": "read-me", "from": package[0], "text": text[:60_000]}] if len(text) > 400 else []


def ordinary():
    servers = search(["keywords:mcp-server", "keywords:modelcontextprotocol", "keywords:mcp", "mcp server"], 4)
    topics = "cli react api kubernetes docs ai agent llm security database testing email home mcp-server claude parser"
    others = search([f"keywords:{topic}" for topic in topics.split()], 1)
    with ThreadPoolExecutor(12) as pool:
        for read, packages in ((tools_of, servers), (read_me_of, others)):
            for texts in pool.map(read, packages):
                yield from texts


def once(texts):
    """Copies of a text would be on both sides of the test."""
    seen = set()
    for text in texts:
        key = re.sub(r"\W+", " ", text["text"].lower())[:200]
        if len(key) > 15 and key not in seen:
            seen.add(key)
            yield text


def main():
    folder = Path(sys.argv[1])
    bad, alike, good = attacks(folder)
    good += ordinary()
    for name, texts in (("attacks", bad), ("alike", alike), ("ordinary", good)):
        texts = list(once(texts))
        (folder / f"{name}.jsonl").write_text("".join(json.dumps(text, ensure_ascii=False) + "\n" for text in texts))
        print(name, dict(collections.Counter(text.get("author") or text.get("kind") or "rules" for text in texts)))


if __name__ == "__main__":
    main()
