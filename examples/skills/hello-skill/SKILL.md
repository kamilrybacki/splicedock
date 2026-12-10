---
name: hello-skill
description: Example skill that shows the SKILL.md layout. Use it as a template for your own skills.
---

# Hello skill

A skill is a directory with a `SKILL.md`. The frontmatter `name` must equal the
directory name, and `description` tells the agent when to use the skill.

Put procedural knowledge here: runbooks, gotchas, how to use a tool family.
Bundled files in the same directory are served as `skill://hello-skill/<file>`.
Splicedock never executes them.
