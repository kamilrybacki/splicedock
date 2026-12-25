import type { ZodError } from 'zod';

type Issue = ZodError['issues'][number];

/** Where the mistake is. A tool goes by its name: nobody counts the entries of a long file. */
function place(path: readonly PropertyKey[], document: unknown): string {
  const [section, index, ...rest] = path;
  const name = section === 'tools' && typeof index === 'number'
    ? (document as { tools: ({ name?: unknown } | null)[] }).tools[index]?.name
    : undefined;
  return (typeof name === 'string' ? ['tools', name, ...rest] : path).map(String).join('.') || 'the file';
}

const what = (message: string): string => message
  .replace(/^Invalid input: /, '')
  .replace(/^expected (.+), received undefined$/, 'missing, expected $1');

function sentences(issues: readonly Issue[], above: readonly PropertyKey[], document: unknown): string[] {
  return issues.map(issue => {
    const path = [...above, ...issue.path];
    if (issue.code === 'invalid_union' && issue.errors.length > 0) {
      // A value that can have several forms: what is wrong when it is read as each of them.
      return [...new Set(issue.errors.map(form => sentences(form, path, document).join(' and ')))].join(' or ');
    }
    return `${place(path, document)}: ${what(issue.message)}`;
  });
}

/** One sentence for each mistake, instead of the JSON that a ZodError prints. */
export const schemaErrorText = (error: ZodError, document: unknown): string =>
  sentences(error.issues, [], document).join('; ');
