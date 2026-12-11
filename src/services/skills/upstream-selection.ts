// Pure selection of which upstream skill sources to compose, given the
// `skills.upstreams` config setting and the names of all known upstreams.
// `false` is off, `true` is every upstream, and a list is the named subset.

/** The `skills.upstreams` config value: off, all, or a named subset. */
export type SkillUpstreamsSetting = boolean | readonly string[];

/**
 * Resolve an upstream setting against the available upstream names. Returns a
 * fresh array; unknown names in a list are ignored, and the result follows
 * `allNames` order so the composed scan order is stable.
 */
export function selectSkillUpstreams(
  setting: SkillUpstreamsSetting,
  allNames: readonly string[],
): string[] {
  if (setting === false) return [];
  if (setting === true) return [...allNames];
  const requested = new Set(setting);
  return allNames.filter((name) => requested.has(name));
}
