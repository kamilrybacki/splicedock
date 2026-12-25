import type { CredentialSource } from '../../../config/types.js';
import type { CredentialBroker, MintTarget } from '../base.js';
import { given } from '../../../common/env.js';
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

/** The header value for `auth: basic`. The line break at the end of a value from a file is part of neither name nor password. */
export async function resolveBasicAuth(auth: { readonly username: { readonly from: string }; readonly password: { readonly from: string } }): Promise<string> {
  const part = async ({ from }: { readonly from: string }): Promise<string> => given(await requireSecret(from)) ?? '';
  return `Basic ${Buffer.from(`${await part(auth.username)}:${await part(auth.password)}`).toString('base64')}`;
}
