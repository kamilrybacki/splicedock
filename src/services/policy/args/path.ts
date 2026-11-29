/** Path syntax for args policies: dotted keys plus array indexes, e.g. `items[0].price` or `items.0.price`. */
export type PathSegment = string | number;

const KEY = /^[^.[\]]+/;
const INDEX = /^\[(\d{1,9})\]/;

export function parsePath(path: string): PathSegment[] {
  if (path.length === 0) throw new Error('path is empty');
  const out: PathSegment[] = [];
  let rest = path;
  let first = true;
  while (rest.length > 0) {
    if (rest.startsWith('[')) {
      const m = INDEX.exec(rest);
      if (!m) throw new Error(`bad index in path "${path}"`);
      out.push(Number(m[1]));
      rest = rest.slice(m[0].length);
      if (rest.length > 0 && !rest.startsWith('[') && !rest.startsWith('.')) {
        throw new Error(`bad path "${path}"`);
      }
      if (rest.startsWith('.')) rest = takeDot(rest, path);
    } else {
      if (!first && rest.startsWith('.')) throw new Error(`empty key in path "${path}"`);
      const m = KEY.exec(rest);
      if (!m) throw new Error(`empty key in path "${path}"`);
      out.push(m[0]);
      rest = rest.slice(m[0].length);
      if (rest.startsWith('.')) rest = takeDot(rest, path);
    }
    first = false;
  }
  return out;
}

function takeDot(rest: string, path: string): string {
  const next = rest.slice(1);
  if (next.length === 0 || next.startsWith('.') || next.startsWith('[')) {
    throw new Error(`empty key in path "${path}"`);
  }
  return next;
}

export type Resolved = { found: true; value: unknown } | { found: false };

const NOT_FOUND: Resolved = { found: false };

/** Reads own properties only. Never walks the prototype chain. */
export function resolvePath(root: unknown, segments: readonly PathSegment[]): Resolved {
  let cur: unknown = root;
  for (const seg of segments) {
    if (Array.isArray(cur)) {
      const idx = typeof seg === 'number' ? seg : /^\d{1,9}$/.test(seg) ? Number(seg) : -1;
      if (idx < 0 || idx >= cur.length) return NOT_FOUND;
      cur = cur[idx];
    } else if (cur !== null && typeof cur === 'object' && typeof seg === 'string') {
      if (!Object.hasOwn(cur, seg)) return NOT_FOUND;
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return NOT_FOUND;
    }
  }
  return { found: true, value: cur };
}
