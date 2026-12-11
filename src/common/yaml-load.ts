import * as yaml from 'js-yaml';

/**
 * Parse one YAML document with the JSON schema (plain JSON types only).
 *
 * js-yaml 5 throws on an empty or comment-only source, where earlier majors
 * returned `undefined`. Callers here treat "no document" as a value they report
 * themselves, so keep that contract: an empty source yields `undefined`, more
 * than one document still throws.
 */
export function loadYamlDocument(text: string, options: { json?: boolean } = {}): unknown {
  const documents = yaml.loadAll(text, { schema: yaml.JSON_SCHEMA, ...options });
  if (documents.length === 0) return undefined;
  if (documents.length > 1) {
    throw new yaml.YAMLException('expected a single document in the stream, but found more');
  }
  return documents[0];
}
