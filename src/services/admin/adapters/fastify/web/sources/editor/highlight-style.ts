/**
 * Syntax colours for the processor editor. Every colour is an admin theme token, so the
 * same style reads well in the light and the dark theme (CodeMirror's defaultHighlightStyle
 * is tuned for a light background only).
 */
import { HighlightStyle, type TagStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

export const HIGHLIGHT_SPECS: readonly TagStyle[] = [
  { tag: [t.keyword, t.operatorKeyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: 'var(--chart-5)', fontWeight: '600' },
  { tag: [t.string, t.special(t.string), t.regexp, t.escape], color: 'var(--chart-3)' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: 'var(--chart-4)' },
  { tag: [t.lineComment, t.blockComment, t.docComment, t.comment], color: 'var(--faint)', fontStyle: 'italic' },
  { tag: [t.typeName, t.className, t.namespace, t.typeOperator], color: 'var(--warning)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: 'var(--chart-1)', fontWeight: '600' },
  { tag: [t.propertyName, t.definition(t.propertyName)], color: 'var(--success)' },
  { tag: [t.variableName, t.definition(t.variableName), t.self], color: 'var(--foreground)' },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], color: 'var(--muted-foreground)' },
  { tag: [t.invalid], color: 'var(--destructive)', textDecoration: 'underline wavy' },
];

export const EDITOR_HIGHLIGHT = HighlightStyle.define([...HIGHLIGHT_SPECS]);
