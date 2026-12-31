# Developing Software Factory

Factory runs a local development workflow inside its host. The current integration ships one Factory preset for DSH Web. DSH supplies the user interface, native child sessions, and execution capabilities. Factory defines the workflow and acceptance gates. The CLI handles installation, removal, diagnostics, and read-only queries. Future hosts integrate through bindings. See the [architecture](docs/architecture.en.md).

## Start work

Run the terminal commands and perform the PR steps below in a repository maintenance session with the required permissions. Delegated Factory roles use only the tools authorized for their role. The DSH host runs project checks.

1. Check `git status --short --branch`, the task scope, and the instructions for the target directory. Work in the assigned worktree on a separate branch and preserve existing user edits. When working in a Factory role, stay within that role and never start a nested workflow.
2. Run `node bin/factory.mjs context` from the repository root to find local references, then read the relevant source and tests. Use `node bin/factory.mjs help` to check the CLI in the current checkout. Record evidence or gaps that affect acceptance and resolve routine decisions from available evidence.
3. Define the expected behavior with a small reproducible case. For bug fixes, reproduce the issue with a focused test when possible and rerun it after the fix. Do not edit `dist/`, `.factory/tools/`, or generated skills directly.

## Find the code by responsibility

| Change | Start here |
| --- | --- |
| Specifications, tool contracts, state transitions, and candidate acceptance | [`src/contract.mjs`](src/contract.mjs), [`src/core/`](src/core/) |
| DSH setup, role prompts, clarification, tool permissions, or child sessions | [`src/dsh/`](src/dsh/), [`teams/factory.json`](teams/factory.json), [delivery skill](src/dsh/skills/factory-delivery/SKILL.md) |
| Git worktree state, candidate fingerprints, local records, concurrency, and recovery | [`src/local/`](src/local/) |
| CLI setup, removal, diagnostics, and operational queries | [`bin/factory.mjs`](bin/factory.mjs), [`src/cli/`](src/cli/) |

Keep host calls in the DSH binding layer and workflow decisions in the core rules. When changing role interactions, align the prompts, structured contracts, and runtime gates. Acceptance requires an actual check receipt and an independent review for the same candidate. Only authorized operators may grant human approval. While in a role, agents must never approve on their behalf, read approval credentials, change the role's rules without authorization, or rewrite run state to advance the workflow. [Workflow and acceptance](docs/architecture.en.md#pipelines)

## Verify and deliver

- Start with a focused test such as `node --test test/gates.test.mjs` and run `npm run check` after changing source. For changes to the DSH preset, native interactions, or plugin setup, also run `npm run test:dsh`. It uses temporary projects and a scripted model without consuming model quota. [Test entry points and coverage](docs/quality-and-testing.en.md)
- To investigate a run, read `factory status`, `factory history`, and `factory metrics` from its original worktree. Record the run ID, stage, reason code, and observed evidence. Reproduce the issue in a separate temporary project and preserve the original session and worktree. Follow the [operations guide](docs/operations.en.md#recovery) to resume or close a run.
- Keep implementation, review, and repair independent. Review the actual diff, acceptance evidence, and coverage gaps. Verify again after repairs. Deliver repository changes through GitHub PRs and never push directly to `main`. After local and required remote checks pass, the work is complete once the PR has merged and the local base is in sync. Release tags must point to the merge result of a PR into `main`.
- When behavior changes, update the relevant documentation and existing translations in the same PR. Follow the [documentation rules](docs/AGENTS.en.md) and [documentation skill](skills/factory-docs/SKILL.md). Keep process notes in [`.agents/notes/`](.agents/notes/README.md) and verified, reusable knowledge in `docs/`. Never record secrets, raw model conversations, or the contents of external knowledge bases.
