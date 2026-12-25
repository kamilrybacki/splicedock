type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `tools.pay`, or `tools[3]` for a list entry without a name. */
function entryPath(path: string, entry: unknown, index: number): string {
  return isObject(entry) && typeof entry['name'] === 'string' ? `${path}.${entry['name']}` : `${path}[${index}]`;
}

/** Paths of the keys that the schema does not know. Zod leaves them out of its result, so
 *  a misspelt or misplaced key would otherwise change nothing and say nothing. */
export function ignoredKeys(document: unknown, config: unknown, path = ''): string[] {
  if (Array.isArray(document) && Array.isArray(config)) {
    return document.flatMap((entry, i) => ignoredKeys(entry, config[i], entryPath(path, entry, i)));
  }
  if (!isObject(document) || !isObject(config)) return [];
  return Object.keys(document).flatMap(key => {
    const at = path === '' ? key : `${path}.${key}`;
    return Object.hasOwn(config, key) ? ignoredKeys(document[key], config[key], at) : [at];
  });
}
