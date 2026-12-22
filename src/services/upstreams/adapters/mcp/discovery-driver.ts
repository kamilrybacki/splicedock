import type { McpProxyToolConfig } from '../../../../config/types.js';
import type { AdmissionService } from '../../../mcp-guard/admission.js';
import type { CredentialBroker } from '../../../secrets/base.js';
import { McpProxyDriver, usesMintedCredential } from './driver.js';

/**
 * The driver for upstream discovery. Discovery has no caller, so a minted auth cannot be
 * resolved: probe the upstream without it (calls mint per caller through the proxy driver).
 * The admission subject still carries the declared auth, or discovery and calls would admit
 * two different digests for one upstream and each would supersede the other's generation.
 */
export function createDiscoveryDriver(
  cfg: McpProxyToolConfig,
  credentials: CredentialBroker,
  guard?: AdmissionService,
): McpProxyDriver {
  const target = usesMintedCredential(cfg.auth) ? { ...cfg, auth: { type: 'none' as const } } : cfg;
  return new McpProxyDriver(target, credentials, undefined, undefined, guard, cfg.auth);
}
