import { describe, expect, it } from 'vitest';
import { createAdmissionSlot } from '../../../src/create-hooks.js';
import type { AdmissionInput } from '../../../src/services/mcp-guard/admission.js';

const input = { subjectKey: 'mcp_proxy:x' } as unknown as AdmissionInput;

describe('createAdmissionSlot', () => {
  it('fails closed while unbound when the guard is enabled', async () => {
    const slot = createAdmissionSlot(true);
    expect((await slot.service.admit(input)).admitted).toBe(false);
  });

  it('admits while unbound when the guard is disabled', async () => {
    const slot = createAdmissionSlot(false);
    expect((await slot.service.admit(input)).admitted).toBe(true);
  });

  it('delegates to the bound service', async () => {
    const slot = createAdmissionSlot(true);
    slot.bind({ admit: async () => ({ admitted: true }) as never });
    expect((await slot.service.admit(input)).admitted).toBe(true);
  });
});
