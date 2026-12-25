/** What a variable holds, without the line break that a value from a file ends with. Undefined when it is empty. */
export const given = (value: string | undefined): string | undefined => value?.replace(/[\r\n]+$/, '') || undefined;
