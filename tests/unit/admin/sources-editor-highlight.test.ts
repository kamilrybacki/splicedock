import { describe, expect, it } from 'vitest';
import { tags } from '@lezer/highlight';
import {
  EDITOR_HIGHLIGHT,
  HIGHLIGHT_SPECS,
} from '../../../src/services/admin/adapters/fastify/web/sources/editor/highlight-style.js';

describe('processor editor syntax highlighting', () => {
  it('takes every colour from a theme token, so it follows the light and dark themes', () => {
    const colours = HIGHLIGHT_SPECS.map((spec) => spec.color).filter((c): c is string => c !== undefined);
    expect(colours.length).toBeGreaterThan(0);
    for (const colour of colours) expect(colour).toMatch(/^var\(--[a-z0-9-]+\)$/);
  });

  it('styles the tokens a processor is made of', () => {
    const covered = [
      tags.keyword,
      tags.string,
      tags.number,
      tags.bool,
      tags.null,
      tags.lineComment,
      tags.blockComment,
      tags.propertyName,
      tags.typeName,
      tags.function(tags.variableName),
      tags.regexp,
      tags.invalid,
    ];
    for (const tag of covered) expect(EDITOR_HIGHLIGHT.style([tag]), String(tag)).toBeTruthy();
  });

  it('is not CodeMirror\'s light-only default style', () => {
    // Tags are cyclic objects, so check only the style values.
    const values = HIGHLIGHT_SPECS.flatMap(({ tag: _tag, ...style }) => Object.values(style));
    expect(values.join(' ')).not.toMatch(/#[0-9a-f]{3,6}/i);
  });
});
