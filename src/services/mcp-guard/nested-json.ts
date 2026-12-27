// JSON inside of JSON. Most MCP servers answer with JSON in a text, so in the JSON of a result it is escaped twice: a line break in it
// is `\\n`. Sito reads that as a backslash and an `n` that belongs to the next word, takes the word for a key and breaks the JSON.
//
// So each text that is JSON is taken out and stands on lines of its own, escaped only once like the rest.

/** Written this way, the expression needs little memory for a long string. */
const STRING = /"[^"\\]*(?:\\.[^"\\]*)*"/gs;
const MAY_BE_JSON = /^"(?:\s|\\[nrt])*[[{]/;

function isJson(text: string): boolean {
  try { return typeof JSON.parse(text) === 'object'; } catch { return false; }
}

/** One JSON, or one on each line as in a log. */
function isJsonOrLines(text: string): boolean {
  return isJson(text) || (text.includes('\n') && text.split('\n').every(line => line.trim() === '' || isJson(line)));
}

export interface Unfolded {
  readonly text: string;
  /** Puts everything back where it was. */
  readonly fold: (text: string) => string;
}

/** `mark` is the beginning of a name that is not in the JSON. */
export function unfold(json: string, mark: string): Unfolded {
  const parts = [json];
  /** How each of them was written, and what it says. */
  const before = [{ string: '', text: json }];
  for (let i = 0; i < parts.length; i++) {
    parts[i] = (parts[i] ?? '').replace(STRING, string => {
      if (!MAY_BE_JSON.test(string)) return string;
      const text = JSON.parse(string) as string;
      if (!isJsonOrLines(text)) return string;
      before.push({ string, text });
      return `"${mark}p${parts.push(text) - 1}_"`;
    });
  }
  const between = `\n${mark}_\n`;
  const places = new RegExp(`"${mark}p(\\d+)_"`, 'g');
  return {
    text: parts.join(between),
    fold: text => {
      const now = text.split(between);
      const put = (i: number): string => (now[i] ?? '').replace(places, (place, inner: string) => {
        const old = before[Number(inner)];
        if (old === undefined) return place;
        const text = put(Number(inner));
        return text === old.text ? old.string : JSON.stringify(text);
      });
      return put(0);
    },
  };
}
