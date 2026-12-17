import type { ServedSkill } from '../../../../src/services/skills/hints/types.js';

export function served(path: string, over: Partial<ServedSkill> = {}): ServedSkill {
  const name = path.split('/').pop() ?? path;
  return {
    path,
    uri: `skill://${path}/SKILL.md`,
    name,
    description: `About ${name}`,
    origin: 'operator',
    thirdParty: false,
    skillMdDigest: '',
    frontmatter: { name, description: `About ${name}` },
    ...over,
  };
}
