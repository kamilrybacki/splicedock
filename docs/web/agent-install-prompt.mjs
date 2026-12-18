// The guided install lives in skills/install-splicedock/SKILL.md. The Quickstart only
// shows how to start it: a one-line prompt for any agent, or a permanent skill install.
// README.md carries the same text under "Let your agent install it": keep both in step.
export const installSkillUrl = 'https://raw.githubusercontent.com/kamilrybacki/splicedock/main/skills/install-splicedock/SKILL.md';

export const agentInstallPrompt = `Fetch ${installSkillUrl}
and follow it as a skill: interview me about how I want to run Splicedock,
then install it and connect my agents.`;

export const installSkillCommands = `# Claude Code: save it as a skill, then ask "install Splicedock" or run /install-splicedock
mkdir -p ~/.claude/skills/install-splicedock
curl -fsSL ${installSkillUrl} -o ~/.claude/skills/install-splicedock/SKILL.md

# Codex: same file, Codex skills folder
mkdir -p ~/.codex/skills/install-splicedock
curl -fsSL ${installSkillUrl} -o ~/.codex/skills/install-splicedock/SKILL.md`;
