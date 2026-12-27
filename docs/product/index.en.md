# Software Factory product overview (example goals and boundaries)

This example describes a software team's goals and the scope of a local delivery workflow whose results people can verify. When you connect a real product knowledge base, use that product's current requirements in place of this example.

## User goals

- Give the factory small tickets with acceptance criteria. Use isolated worktrees, independent roles, and verifiable evidence to implement, review, and merge changes.
- Assign planning, implementation, independent review, and repair to different roles. Bots provide recommendations and evidence. The engine runs checks, applies policy, and serializes merges. When human confirmation is required, the operator verifies the candidate commit and approves or rejects it.
- Projects can require delivery through pull requests. Passing local checks makes a candidate eligible for submission. Dependent tickets can proceed only after the factory verifies that the local base includes the remote merge result.
- Keep evidence when automatic repair cannot resolve a failed check. A person decides whether to retry, adjust the scope, or adopt retrospective recommendations.
- Make each ticket's stages, check results, policy rationale, and human decisions available for verification. Retrospectives provide only aggregate counts and recommendations.

## Scope and exclusions

- The factory does not host code, models, or credentials or decide whether to relax protected paths on anyone's behalf. It can merge low-risk PRs only when the project explicitly enables this behavior.
- Do not rebuild the workflow engine or customize stage order for individual tickets. The contract and team template define stages and permissions.
- Documentation and skills undergo the same independent review and engine checks. See [retrospectives and evolution](../evolution.en.md#productivity-branches-and-document-delivery) for required evidence and working examples.
- See the [operations guide](../operations.en.md) for installation, upgrades, and recovery, and [architecture](../architecture.en.md) for platform extensions and module structure.

## Acceptance boundaries

- For requirements that must block a merge, projects should provide reproducible automated checks or explicitly require human confirmation. A reviewer's defect report cannot change ticket state directly.
- Limit the product knowledge base to user goals and boundaries. Keep implementation lists, module layouts, and installation steps elsewhere.
