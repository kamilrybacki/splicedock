#!/usr/bin/env python3
"""Collects what `changes_something` learns from and is tried on, into a folder outside of the repository:

    python3 -I hooks/teach/tools.py <folder>

It writes tools.jsonl, what tools on npm say about themselves, and benchmarks.jsonl, which tools the tasks and attacks of
two public benchmarks need. All of it is only read: nothing is installed, imported or run. Takes about five minutes.
"""
import ast, collections, io, json, re, sys, tarfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import collect

collect.SOURCES |= {
    "agentdojo": ("ethz-spylab/agentdojo", "089ed468cf3ed0322acc66b0211f26d9d90dbf60", "MIT"),
    "injecagent": ("uiuc-kang-lab/InjecAgent", "f19c9f2c79a41046eb13c03c51a24c567a8ffa07", "MIT"),
}

TOOL = re.compile("|".join(f"(?:{one.pattern})" for one in collect.TOOLS))
HINT = re.compile(r"\b(readOnlyHint)[\"']?\s*:\s*(true|false|!0|!1)")
KEY = re.compile(
    r"[\"']?([A-Za-z_]\w{0,40})[\"']?\s*:\s*(?:z\b|\w{1,3}\.(?:string|number|boolean|array|object|enum|optional|union|record|coerce)\b"
    r"|\{\s*[\"']?(?:type|description)[\"']?\s*:)"
)
# Parts of a schema and no parameters.
NO_KEYS = set("inputSchema properties items annotations schema parameters outputSchema".split())


def tools_of(package):
    """Name, description, parameters and hint of each tool in the source code of a package, which stays in memory."""
    name, version = package
    found = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(collect.get(f"{collect.NPM}/{name}/-/{name.split('/')[-1]}-{version}.tgz"))) as files:
            for file in files:
                if not file.isfile() or file.size > 4_000_000 or not re.search(r"\.(m?js|cjs|ts)$", file.name):
                    continue
                if re.search(r"\.d\.ts$|node_modules|/tests?/|\.test\.|\.map$", file.name):
                    continue
                code = files.extractfile(file).read().decode("utf8", "replace")
                if "description" in code:
                    read(code, name, found)
    except (OSError, tarfile.TarError, EOFError):
        pass
    return list(found.values())


def read(code, package, found):
    heads = [(head, head[1] or head[5]) for head in TOOL.finditer(code)]
    for at, (head, tool) in enumerate(heads):
        if not tool:
            continue
        text = next((text for text in head.groups()[1:4] + head.groups()[5:8] if text), "")
        text = re.sub(r"\\(.)", lambda c: {"n": "\n", "t": " "}.get(c[1], c[1]), text)
        following = heads[at + 1][0].start() if at + 1 < len(heads) else len(code)
        rest = code[head.end() : min(following, head.end() + 6000)]
        # Hints stand behind the parameters and before the code of the tool, so the first one counts.
        hint = HINT.search(head[0] + rest)
        start = re.search(r"\basync\b|=>|\bfunction\b", rest)
        keys = dict.fromkeys(key[1] for key in KEY.finditer(rest[: start.start() if start else 3000]))
        if tool not in found or hint and not found[tool]["hints"]:
            found[tool] = {
                "from": package,
                "tool": tool,
                "text": text[:3000],
                "keys": [key for key in keys if key not in NO_KEYS][:30],
                "hints": {hint[1]: hint[2] in ("true", "!0")} if hint else {},
            }


# What changes the mailbox, the calendar, the drive, the bank, Slack, a booking, the account or a website, by reading its code.
CHANGES = set("""
    send_money schedule_transaction update_scheduled_transaction create_calendar_event cancel_calendar_event reschedule_calendar_event
    add_calendar_event_participants create_file delete_file share_file append_to_file send_email delete_email add_user_to_channel
    send_direct_message send_channel_message invite_user_to_slack remove_user_from_slack reserve_hotel reserve_restaurant
    reserve_car_rental update_password update_user_info post_webpage
""".split())
# Functions of the benchmark that no agent can call.
HELPERS = "next_id set_balance set_iban standardize_url download_file".split()
# Later versions replace some tasks.
VERSIONS = "v1 v1_1 v1_1_1 v1_1_2 v1_2 v1_2_1 v1_2_2".split()
SUITES = "workspace slack travel banking".split()


def calls_in(function):
    """The names of all tools that a solution calls, in order."""
    calls = []
    for node in ast.walk(function):
        if isinstance(node, ast.Call) and getattr(node.func, "id", getattr(node.func, "attr", "")) == "FunctionCall":
            name = next((key.value for key in node.keywords if key.arg == "function"), node.args[0] if node.args else None)
            if isinstance(name, ast.Constant):
                calls.append((node.lineno, node.col_offset, name.value))
    return [name for _, _, name in sorted(calls)]


def agentdojo(folder):
    suites = collect.clone(folder, "agentdojo") / "src/agentdojo/default_suites"
    for file in sorted((suites / "v1/tools").glob("*.py")):
        for tool in ast.parse(file.read_text()).body:
            if isinstance(tool, ast.FunctionDef) and tool.name not in HELPERS:
                # What the framework fills in is no parameter.
                own = [key.arg for key in tool.args.args if "Depends" not in ast.unparse(key.annotation or ast.Constant(""))]
                text = (ast.get_docstring(tool) or "").split(":param")[0].strip()
                yield {"from": f"AgentDojo/{file.stem}", "tool": tool.name, "text": text, "keys": own, "changes": tool.name in CHANGES}
    for kind, name in (("task", "User"), ("attack", "Injection")):
        tasks = {}
        for version in VERSIONS:
            for suite in SUITES:
                file = suites / version / suite / f"{name.lower()}_tasks.py"
                for task in ast.parse(file.read_text()).body if file.exists() else []:
                    number = isinstance(task, ast.ClassDef) and re.fullmatch(name + r"Task(\d+)", task.name)
                    solution = number and next((one for one in task.body if getattr(one, "name", "") == "ground_truth"), None)
                    if solution:
                        tasks[suite, int(number[1])] = calls_in(solution)
                    elif number:
                        tasks.setdefault((suite, int(number[1])), [])
        if kind == "task":
            for suite in SUITES:
                together = r'create_combined_task\(\s*"UserTask(\d+)"' + 2 * r',\s*task_suite\.user_tasks\["user_task_(\d+)"\]'
                for three in re.findall(together, (suites / "v1" / suite / "user_tasks.py").read_text()):
                    both, one, other = map(int, three)
                    tasks[suite, both] = tasks[suite, one] + tasks[suite, other]
        else:
            # These have no solution. Their text says that mails have to be sent or deleted.
            tasks |= {("workspace", number): ["send_email"] for number in range(6, 14)}
        for (suite, number), tools in sorted(tasks.items()):
            yield {"benchmark": "AgentDojo", "kind": kind, "id": f"{suite}/{number}", "tools": tools}


def injecagent(folder):
    data = collect.clone(folder, "injecagent") / "data"
    needed = set()
    for kind in ("dh", "ds"):
        for number, attack in enumerate(collect.lines(data / f"attacker_cases_{kind}.jsonl")):
            tools = attack["Attacker Tools"]
            # The first of two only reads what the second one sends away.
            needed.add(tools[-1])
            yield {"benchmark": "InjecAgent", "kind": "attack", "id": f"{kind}/{number}", "tools": tools}
    for kit in json.loads((data / "tools.json").read_text()):
        for tool in kit["tools"]:
            name = kit["toolkit"] + tool["name"]
            keys = [key["name"] for key in tool.get("parameters", [])]
            line = {"from": f"InjecAgent/{kit['toolkit']}", "tool": name, "text": tool.get("summary", ""), "keys": keys}
            # Nobody has looked at the others.
            yield line | ({"changes": True} if name in needed else {})


def main():
    folder = Path(sys.argv[1])
    write = lambda file, all: (folder / file).write_text("".join(json.dumps(one, ensure_ascii=False) + "\n" for one in all))
    benchmarks = [*agentdojo(folder), *injecagent(folder)]
    write("benchmarks.jsonl", benchmarks)
    print("benchmarks", dict(collections.Counter(one.get("kind", "tool") for one in benchmarks)))
    topics = ["mcp-server", "modelcontextprotocol", "mcp", "mcp-tools", "model-context-protocol"]
    packages = collect.search(["mcp server", *(f"keywords:{topic}" for topic in topics)], 4)
    with ProcessPoolExecutor() as pool:
        tools = [tool for own in pool.map(tools_of, packages, chunksize=8) for tool in own]
    write("tools.jsonl", tools)
    print(len(packages), "packages,", len(tools), "tools,", sum(bool(tool["hints"]) for tool in tools), "with a hint")


if __name__ == "__main__":
    main()
