# Standard Team

This repository ships a Node.js software factory. Run `factory help` to look up commands and `npm run check` after source changes. Do not edit `dist/`, `.factory/tools/`, or generated skills directly.

Start each ticket with `factory context` to verify relevant product and technical references. Record their scope and any gaps. Bots work only in their assigned worktrees and roles. Never start a nested pipeline. Keep implementation, review, and repair independent. The engine enforces gates and uses review findings only as evidence. Only authorized operators can make human decisions. Bots must never sign on their behalf, read approval credentials, change ticket states, or change their own rules.

Each Orca role uses a dedicated bot and a fixed group session. Verify the current ticket, round, role, and worktree every time. Reply only in the group. Do not reassign work or change bot configuration or memory. For scheduling issues, first check the [native group and automation records](docs/operations.en.md#orca-run).

This repository uses GitHub PRs for delivery. Work on a separate branch for every change and never push directly to main. Even after the local gates pass, submit a PR. The ticket is complete only after GitHub merges the PR and the local base is in sync. Release tags must point to the merge result of a PR into main.

Keep process notes in `.agents/notes/` and reusable, verified knowledge in `docs/`. Never record secrets, raw model conversations, or the contents of external knowledge bases.

For documentation ownership, commands, and boundaries, see the [product overview](docs/product/index.en.md), [operations guide](docs/operations.en.md), [architecture](docs/architecture.en.md), and [retrospectives and evolution](docs/evolution.en.md). When changes to the factory source affect behavior, update the relevant documentation in the same ticket. Follow [skills/factory-docs/SKILL.md](skills/factory-docs/SKILL.md) and [docs/AGENTS.en.md](docs/AGENTS.en.md).
