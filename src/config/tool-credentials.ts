/**
 * Credentials live on the tool definition. A `mint:` source is resolved per
 * caller through the credential_providers broker, so it is valid there like
 * any other source.
 */

/** Every minting credential source inside an HTTP auth object, with its field name. */
export function authMintSources(auth: unknown): Array<{ field: string; mint: string }> {
  if (!auth || typeof auth !== 'object') return [];
  const record = auth as Record<string, unknown>;
  if (record['type'] === 'bearer') return mintSource('token', record['token']);
  if (record['type'] === 'header') return mintSource('value', record['value']);
  return [];
}

function mintSource(field: string, source: unknown): Array<{ field: string; mint: string }> {
  if (source && typeof source === 'object' && typeof (source as { mint?: unknown }).mint === 'string') {
    return [{ field, mint: (source as { mint: string }).mint }];
  }
  return [];
}
