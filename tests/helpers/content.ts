// Narrowing for tool results. Results reach tests as several shapes (an MCP client's
// `CompatibilityCallToolResult`, the in-process `ToolResult` whose `content` is optional, a
// built-in tool's `{content, isError}`), none of which promise a text block at index 0. These
// helpers parse the shape and throw a readable error when it is not what the test expects,
// instead of letting `undefined.text` fail somewhere less obvious.
import { z } from 'zod';

const contentBlockSchema = z.looseObject({ type: z.string() });
const resultSchema = z.looseObject({ content: z.array(contentBlockSchema) });

export type ContentBlock = z.infer<typeof contentBlockSchema>;

/** The content blocks of a tool result; throws if the result carries none. */
export function contentOf(result: object): ContentBlock[] {
  const parsed = resultSchema.safeParse(result);
  if (!parsed.success) throw new Error(`expected a tool result with content, got ${JSON.stringify(result)}`);
  return parsed.data.content;
}

/** The text of one content block; throws if it is not a text block. */
export function blockText(block: ContentBlock | undefined): string {
  if (block === undefined) throw new Error('expected a content block, got none');
  if (block.type !== 'text' || typeof block.text !== 'string') {
    throw new Error(`expected a text content block, got ${JSON.stringify(block)}`);
  }
  return block.text;
}

/** The text of the result's content block at `index` (default: the first). */
export function textOf(result: object, index = 0): string {
  return blockText(contentOf(result)[index]);
}

/** The first text block parsed as JSON. */
export function jsonOf(result: object): unknown {
  return JSON.parse(textOf(result));
}
