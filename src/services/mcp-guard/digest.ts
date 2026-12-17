// Subject and manifest digests, plus the revocation generation reducer.
// Pure apart from node:crypto hashing.

import { createHash } from 'node:crypto';
import { canonicalize, CanonicalizeError } from './canonical.js';
import type {
  GenerationEvent,
  GenerationState,
  ManifestProjection,
  SubjectSections,
} from '../../contracts/internal/mcp-guard/subject.js';

export const MANIFEST_DIGEST_VERSION = 'mcp-manifest/1';
export const SUBJECT_DIGEST_VERSION = 'mcp-subject/1';

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sortByName(list: ReadonlyArray<{ readonly name: string }>, what: string) {
  const names = new Set<string>();
  for (const item of list) {
    if (typeof item.name !== 'string') throw new CanonicalizeError(`${what} without a name`);
    if (names.has(item.name)) throw new CanonicalizeError(`duplicate ${what} name: ${item.name}`);
    names.add(item.name);
  }
  // Default sort compares UTF-16 code units, as the ADR requires.
  return [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Digest of the client-visible manifest: outer lists sorted by name, nested order kept. */
export function manifestDigest(manifest: ManifestProjection): string {
  const body = canonicalize({
    tools: sortByName(manifest.tools, 'tool'),
    prompts: sortByName(manifest.prompts, 'prompt'),
  });
  return `${MANIFEST_DIGEST_VERSION}:sha256:${sha256Hex(body)}`;
}

export function subjectDigest(subject: SubjectSections): string {
  const body = canonicalize({
    identity: subject.identity,
    capabilities: subject.capabilities,
    execution: subject.execution,
    policy: subject.policy,
  });
  return `${SUBJECT_DIGEST_VERSION}:sha256:${sha256Hex(body)}`;
}

/** Revocation counter: monotonic, and every state-changing event advances it. */
export function advanceGeneration(state: GenerationState, event: GenerationEvent): GenerationState {
  switch (event.type) {
    case 'revoke':
      return { generation: state.generation + 1, subject: state.subject, admitted: false };
    case 'admit':
      return { generation: state.generation + 1, subject: state.subject, admitted: true };
    case 'subject-changed':
      if (event.subject === state.subject) return state;
      return { generation: state.generation + 1, subject: event.subject, admitted: false };
  }
}
