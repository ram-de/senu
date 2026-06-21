# senu — Agent Setup

## Skills (Claude Code + gstack)

This repo uses two kinds of skills. After cloning, set both up once.

### 1. Project-local skills (already in this repo)

The skills under `.claude/skills/` are checked in and work as soon as you open
the repo in Claude Code — no install step. They were copied from
`sidira-simulator`. The third-party ones are pinned in `skills-lock.json`
(source repo + content hash) so they can be re-fetched or audited.

Included: `design-motion-principles`, `design-taste-frontend`, `efficient-fable`,
`efficient-frontier`, `frontend-design`, `gitnexus`, `impeccable`,
`pythia-session`, `quick-recap`, `stay-within-limits`, `ui-ux-pro-max`,
`visual-plan`, `visual-recap`.

### 2. gstack slash commands (global, install once per machine)

We use [gstack](https://github.com/garrytan/gstack) for the slash commands
(`/browse`, `/qa`, `/review`, `/ship`, `/codex`, `/office-hours`, etc.). gstack
is **not** vendored into this repo — it's ~1.2 GB of binaries and `node_modules`.
Install it globally once and the commands work in any directory:

```bash
git clone --single-branch --depth 1 https://github.com/garrytan/gstack.git ~/.claude/skills/gstack \
  && cd ~/.claude/skills/gstack && ./setup
```

Already have gstack on this machine? Just re-run setup / upgrade:

```bash
cd ~/.claude/skills/gstack && ./setup   # or run /gstack-upgrade inside Claude Code
```

After install, for all web browsing use the `/browse` skill from gstack — never
the `mcp__claude-in-chrome__*` tools.

Common gstack commands:

| When | Skill | What it does |
|---|---|---|
| Starting a non-trivial chunk of work | `/plan-eng-review` | Locks architecture decisions before code. |
| At a PR boundary | `/codex` | Cross-model second opinion. |
| Before merging a frontend change | `/qa` | Live browser test of the running app. |
| Before declaring a feature done | `/review` | Independent diff review with adversarial pass. |
| Plan a feature end-to-end | `/autoplan` then `/ship` | Plan → implement → ship. |
| End of a sprint | `/retro` | Captures lessons. |

**Don't run a skill just because it exists.** Each one has a real token + time
cost — pick by the trigger column above.

### `/pythia-session` — shared session state

`/pythia-session` is project-local (lives at `.claude/skills/pythia-session/`).
It writes working state to `sessions/<domain>/context.md`, committed to git so
collaborators see state on `git pull`. The `pythia-` prefix avoids collisions
with user-level `/session` skills.
