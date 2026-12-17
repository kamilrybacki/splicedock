// Resolves the guard's on/off setting, static or runtime-switched. An unreadable switch keeps the guard ON.
export async function guardOn(enabled: boolean | (() => Promise<boolean>)): Promise<boolean> {
  if (typeof enabled === 'boolean') return enabled;
  try { return await enabled(); } catch { return true; }
}
