// Archive detection by magic bytes: a skill should ship readable files, not
// packed payloads the scanner cannot see into.

export function isArchive(bytes: Uint8Array): boolean {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return true;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return true;
  if (bytes.length >= 262) {
    const magic = String.fromCharCode(...bytes.subarray(257, 262));
    if (magic === 'ustar') return true;
  }
  return false;
}
