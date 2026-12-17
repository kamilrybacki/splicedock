import { credentialAdapters } from '../../src/services/secrets/adapters/index.js';
import { createCredentialBroker } from '../../src/services/secrets/broker.js';
import type { CredentialBroker } from '../../src/services/secrets/base.js';
import type { z } from 'zod';
import { commandProviderSchema } from '../../src/config/schema.js';

/** A broker that refuses to mint: for tests whose subject never resolves a `mint:` reference. */
export function unusedBroker(): CredentialBroker {
  return {
    async resolve(providerName: string): Promise<string> {
      throw new Error(`unexpected credential resolve for "${providerName}"`);
    },
    async revokeProfile(): Promise<void> {},
    async forgetProfile(): Promise<void> {},
    close(): void {},
  };
}

/** A real broker over the in-memory store with the given command providers. Each one is parsed
 *  through the real schema, so a fixture only has to name what it overrides. */
export function memoryBroker(
  providers: Record<string, z.input<typeof commandProviderSchema>> = {},
): CredentialBroker {
  const parsed = Object.fromEntries(
    Object.entries(providers).map(([name, provider]) => [name, commandProviderSchema.parse(provider)]),
  );
  return createCredentialBroker(
    { providers: parsed, storage: { type: 'memory', prefix: '' } },
    credentialAdapters,
  );
}
