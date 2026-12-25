/** Linux starts no command with a longer argument. */
const MAX_BYTES = 131_071;

/** The place of the first argument that is too long, or -1. */
export const findTooLong = (argv: readonly string[]): number => argv.findIndex(arg => Buffer.byteLength(arg) > MAX_BYTES);

export const tooLongMessage = (argument: string): string =>
  `${argument} has more than ${MAX_BYTES} bytes. The system starts no command with it`;
