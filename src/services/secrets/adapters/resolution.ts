import type { CredentialSource } from '../../../config/types.js';
import type { CredentialBroker, MintTarget } from '../base.js';
import { requireSecret } from './vault/guard.js';

/** What a header cannot carry, such as a line break. `fetch` quotes such a value in its error, and agents and logs get that. */
const NOT_FOR_HEADERS = /[^\t\x20-\x7e\x80-\xff]/;

/**
 * Resolve one credential binding for a header. `from:` stays a plain reference resolved per
 * call; `mint:` asks the broker, which caches, persists and refreshes.
 */
export async function resolveCredentialSource(
  source: CredentialSource,
  target: MintTarget,
  broker: CredentialBroker,
): Promise<string> {
  const value = ('from' in source ? await requireSecret(source.from) : await broker.resolve(source.mint, target)).trim();
  if (value === '') throw new Error('secret_missing');
  if (NOT_FOR_HEADERS.test(value)) throw new Error('secret_invalid');
  return value;
}
