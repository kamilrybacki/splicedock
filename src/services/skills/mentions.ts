// Finds what the files of a skill mention that is on a threat list (ADR 0020): packages, repositories,
// marketplace listings and hosts.
//
// The list is in memory, so the text is not parsed with care: whatever looks like a host, an owner/name
// pair or a pinned version is looked up, and only entries of the list are ever reported. The name of a
// package alone is often an ordinary word. It counts only behind a program that installs packages, or
// where a file declares what it needs. Every pattern here takes linear time, because the text is untrusted.

import type { Finding, ScanFile } from './scan/index.js';
import { decodeText, splitLines } from './scan/text.js';

interface Entry {
  /** As the list has it: a host, `npm:name@version`, `github:owner/name`. */
  readonly value: string;
  readonly label: string;
}

export interface ThreatList {
  /** By what stands in a text: a host, `owner/name` or `name@version`. */
  readonly words: ReadonlyMap<string, readonly Entry[]>;
  /** Packages without a version, by `registry:name`. */
  readonly packages: ReadonlyMap<string, Entry>;
}

export interface Mention extends Entry {
  readonly file: string;
  readonly line: number;
}

/** What the threat lists say about one skill. */
export interface ListedMentions {
  /** `none`: only reported, because the list is watched or the label is too weak. */
  readonly action: 'block' | 'review' | 'none';
  /** One for each mention, with the entry as its excerpt. */
  readonly findings: readonly Finding[];
}

/** Compares the files of a skill with one snapshot of the lists. The digest covers all of the files. */
export type MentionCheck = (path: string, digest: string, files: readonly ScanFile[]) => ListedMentions;

const REGISTRIES = ['npm', 'pypi', 'crates.io'];
/** Programs that install or run packages by name, and their registry. */
const INSTALLERS: readonly (readonly [program: RegExp, registry: string])[] = [
  [/^(?:npm|npx|pnpm|pnpx|yarn|bunx?)$/, 'npm'],
  [/^(?:pip[\d.]*|pipx|uvx?|poetry|pdm)$/, 'pypi'],
  [/^cargo$/, 'crates.io'],
];
/** Addresses that name a package, and the installer they stand for. */
const PACKAGE_PAGES: readonly (readonly [address: RegExp, installer: string])[] = [
  [/\bnpm:(?=[@\w])|\bnpmjs\.com\/package\/|\bunpkg\.com\/|\bjsdelivr\.net\/npm\/|\besm\.sh\//g, ' npm '],
  [/\bpypi:(?=\w)|\bpypi\.org\/project\//g, ' pip '],
  [/\bcrates\.io\/crates\//g, ' cargo '],
];
/** Files that list packages as plain text, and the installer that reads them. */
const MANIFESTS: readonly (readonly [path: RegExp, installer: string])[] = [
  [/(?:^|\/)(?:requirements[^/]*\.txt|pyproject\.toml|Pipfile|uv\.lock|poetry\.lock)$/, 'pip'],
  [/(?:^|\/)Cargo\.(?:toml|lock)$/, 'cargo'],
];
/** The header of a Python script that lists its packages (PEP 723). */
const SCRIPT_HEADER = /^# \/\/\/ script[^\n]*\n((?:#[^\n]*\n)*?)# \/\/\//m;
/** An MCP server as JSON, TOML or YAML: `"command": "npx", "args": ["-y", "name"]`. */
const MCP_COMMAND = /\bcommand["']?\s*[:=]\s*["']?([^\s"',\]}]{1,200})["']?[\s,]*["']?args["']?\s*[:=]\s*([^\]]{0,1000})/g;
/** One package in the metadata of a skill: `"kind": "node", "package": "name"`. */
const DECLARED_PACKAGE = /\bpackage["']?\s*[:=]\s*["']([^"'\s]{1,214})["']/g;
/** Characters that end a name, a host, a version or a path. */
const BETWEEN = /[\s"'`<>()[\]{}|\\,;&$*?#:=^~]+/;
/** Longer than any host, or any name with its version. */
const MAX_CHARS = 300;

const pypiName = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-');

/** Prepares the entries of a list for `mentionsIn`. */
export function threatList(indicators: Iterable<{ readonly kind: string; readonly value: string; readonly severity: string }>): ThreatList {
  const words = new Map<string, Entry[]>();
  const packages = new Map<string, Entry>();
  for (const { kind, value, severity: label } of indicators) {
    const colon = kind === 'host' ? -1 : value.indexOf(':');
    const name = value.slice(colon + 1);
    const inRegistry = REGISTRIES.includes(value.slice(0, colon));
    if (inRegistry && name.indexOf('@', 1) < 0) {
      packages.set(value, { value, label });
      continue;
    }
    const key = inRegistry ? name : name.toLowerCase();
    words.set(key, [...(words.get(key) ?? []), { value, label }]);
  }
  return { words, packages };
}

/** What stands in a text that can be an entry: hosts, owner/name pairs and pinned versions. */
function* wordsIn(text: string): Generator<string> {
  // name[extra]==1.0 is the same as name@1.0.
  const plain = text.replace(/\[[\w ,.-]{0,100}\](?==)/g, '').replaceAll('==', '@');
  for (const word of plain.split(BETWEEN)) {
    let before = '';
    for (const raw of word.split('/')) {
      const part = raw.length > MAX_CHARS ? '' : raw.replace(/\.+$/, '');
      if (part !== '') {
        const at = part.lastIndexOf('@');
        yield part;
        if (at > 0) yield `${pypiName(part.slice(0, at))}${part.slice(at)}`;
        // A host, and every domain that it belongs to.
        const host = part.slice(at + 1).toLowerCase();
        for (let dot = host.indexOf('.'); dot > 0; dot = host.indexOf('.', dot + 1)) yield host.slice(dot + 1);
        if (at > 0 || host !== part) yield host;
        if (before !== '') {
          yield `${before}/${part}`;
          // owner/name.git, @owner/name, owner/name@ref
          yield `${before.replace(/^@/, '')}/${part.replace(/@.*$/, '').replace(/\.git$/, '')}`.toLowerCase();
        }
      }
      before = part;
    }
  }
}

/** The packages behind an installer, up to the end of the command or sentence, as `registry:name`. */
function* packagesIn(text: string): Generator<string> {
  let spelled = text;
  for (const [address, installer] of PACKAGE_PAGES) spelled = spelled.replace(address, installer);
  for (const command of spelled.split(/[;|&]+/)) {
    let registry: string | undefined;
    for (const word of command.split(/[\s"'`,()[\]{}<>]+/)) {
      const program = word.length > MAX_CHARS ? '' : word.slice(word.lastIndexOf('/') + 1).replace(/\.(?:cmd|exe)$/, '');
      const known = INSTALLERS.find(([name]) => name.test(program));
      if (known !== undefined) {
        registry = known[1];
        continue;
      }
      const name = /^(?:@[^/@]{1,214}\/)?[^/@=~!^:]{1,214}/.exec(word)?.[0].replace(/\.+$/, '');
      if (registry !== undefined && name) yield `${registry}:${registry === 'pypi' ? pypiName(name) : name}`;
      if (/[.:]$/.test(word)) registry = undefined;
    }
  }
}

/** `name@version` of everything that a package.json or package-lock.json lists. */
function npmPackages(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) return [];
  const manifest = parsed as Record<string, Record<string, unknown> | undefined>;
  const listed = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
    .flatMap((field): [string, unknown][] => Object.entries(Object(manifest[field])));
  const locked = Object.entries(Object(manifest['packages'])).map(([path, entry]): [string, unknown] => [
    path.split('node_modules/').at(-1)!, (Object(entry) as { version?: unknown }).version,
  ]);
  return [...listed, ...locked].map(([name, version]) => (typeof version === 'string' ? `${name}@${version}` : name));
}

/** The packages that a file declares, written as one command. */
function declaredBy(path: string, text: string): string {
  if (/(?:^|\/)package(?:-lock)?\.json$/.test(path)) return `npm ${npmPackages(text).join(' ')}`;
  const manifest = MANIFESTS.find(([file]) => file.test(path));
  // A lock file has the version below the name.
  if (manifest) return `${manifest[1]} ${text.replace(/\bname = "([^"\n]{1,214})"\r?\nversion = "([^"\n]{1,100})"/g, '$1@$2')}`;
  const header = SCRIPT_HEADER.exec(text)?.[1];
  return header === undefined ? '' : `pip ${header}`;
}

/** Everything in the files that is on the list, each entry once, at the first place that mentions it. */
export function mentionsIn(files: readonly ScanFile[], list: ThreatList): Mention[] {
  const found = new Map<string, Mention>();
  for (const { path: file, bytes } of files) {
    const text = decodeText(bytes);
    if (text === undefined) continue;
    const look = (part: string, lineOf: (entry: Entry) => number): void => {
      const report = (entry: Entry | undefined): void => {
        if (entry !== undefined && !found.has(entry.value)) found.set(entry.value, { ...entry, file, line: lineOf(entry) });
      };
      for (const word of wordsIn(part)) list.words.get(word)?.forEach((entry) => report(entry));
      for (const name of packagesIn(part)) report(list.packages.get(name));
    };
    const lineAt = (index: number): number => splitLines(text.slice(0, Math.max(index, 0))).length;

    const lines = splitLines(text);
    lines.forEach((line, index) => {
      // A command can go on in the next lines.
      let whole = line;
      for (let next = index + 1; whole.endsWith('\\') && next < lines.length && next - index < 20; next += 1) whole = `${whole.slice(0, -1)} ${lines[next]}`;
      look(whole, () => index + 1);
    });
    for (const match of text.matchAll(MCP_COMMAND)) look(`${match[1]} ${match[2]}`, () => lineAt(match.index));
    for (const match of text.matchAll(DECLARED_PACKAGE)) {
      for (const installer of ['npm', 'pip', 'cargo']) look(`${installer} ${match[1]}`, () => lineAt(match.index));
    }
    look(declaredBy(file, text), ({ value }) => lineAt(text.indexOf(value.slice(value.indexOf(':') + 1).replace(/(?<=.)@.*$/, ''))));
  }
  return [...found.values()];
}
