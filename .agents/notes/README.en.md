# Process notes

Decision notes explain the reasons for a decision, alternatives considered, and how to verify the outcome. Temporary evidence captures retrospective and acceptance results. Move verified facts of lasting value into [docs/](../../docs/AGENTS.en.md).

## Directory layout

```text
.agents/notes/
  proposed/<category>/yyyy-mm-dd-topic.md     Proposed, pending implementation
  implemented/<category>/yyyy-mm-dd-topic.md  Implemented, updated with actual results
  rejected/<category>/yyyy-mm-dd-topic.md     Rejected, retained only to prevent misuse
  archived/<category>/yyyy-mm-dd-topic.md     Implemented, frozen, no longer guides work
  factory/                                    Retrospectives from factory retro --write
  acceptance/                                 Acceptance records and screenshots
```

Use the date when the topic was first proposed. The six categories are `feature`, `bug-fix`, `simplification`, `architecture`, `process`, and `testing`. See [factory-docs](../../skills/factory-docs/SKILL.md#决策笔记) for definitions. Browse or search by directory. Do not create a central index.

Read the rules for the relevant state before making a transition: [proposed](proposed/AGENTS.en.md), [implemented](implemented/AGENTS.en.md), [rejected](rejected/AGENTS.en.md), [archived](archived/AGENTS.en.md).

## When to write a decision note

Write a note only when the rationale affects future work and the code, tests, and current documentation cannot explain it. Skip mechanical changes and minor interface adjustments. Update any existing note for the same decision.

## Format

```markdown
# Note: <title>

Status: proposed | implemented | rejected (one sentence explaining why)

## Problem
## Proposal (proposed) or Decision (implemented)
## Alternatives
## Acceptance criteria and risks (proposed) or Impact and verification (implemented)
```

- Explain the problem independently of the proposed solution.
- Always include alternatives that you actually considered and explain why you ruled them out.
- Give reproducible commands, test names, or a pointer to the review findings. State the scope and remaining gaps.
- After implementation, move the note from `proposed/` to `implemented/`, set its status to `implemented`, rewrite the proposal as a decision in the present tense, and incorporate the acceptance criteria into the impact and verification section.

## Replacement and archiving

- For a full replacement, preserve any unique rationale, alternatives, impact, and verification gaps from the old note. Fix inbound links before deleting or archiving it.
- For a partial replacement, keep both notes and link them to each other. Maintain any facts in the earlier note that still apply.
- Archive only implemented notes. When moving a note into `archived/<分类>/`, add “Archived: yyyy-mm-dd” below the status line and freeze the file. Reject or delete unimplemented proposals instead of archiving them.

## Evidence directories

Treat the contents of `factory/` and `acceptance/` as evidence only. Retrospectives contain aggregate counts and fixed categories and exclude raw logs. Evidence must meet the [promotion criteria](#promotion-gate), undergo independent review, and receive human confirmation before it can enter `docs/`. Review comments alone cannot authorize a merge.

## Promotion Gate

1. Provide reproducible records of reviews, checks, and board statistics. A result from simulated data alone, such as an L2 test fixture, cannot establish behavior in a real project.
2. State the scope and gaps. Remove times, keys, private paths and raw text.
3. When promoting from `.agents/notes/` to `docs/`, create a separate ticket with `--require-human`. After the operator verifies evidence and approves the candidate, it still must pass the integration check to be merged.

## Privacy

Keep secrets, tokens, personal data, raw model conversations, external knowledge base contents, raw logs, and private local paths out of all notes. Redact screenshots first.
