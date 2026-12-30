# Evidence and Evolution

## Fixed Baseline

- Gather evidence against a fixed code baseline: the repository list in the overview plus `code_baseline` in each document's front matter (repository, branch or version, commit SHA).
- For production runtime state, add actual deployment and runtime evidence; code alone does not prove what runs.
- When a baseline moves, re-review the affected L1, L2, shared topics, and diagrams in the same change.
- Verify reference projects against their source at a fixed version or commit (a code-wiki or repository Q&A tool is one option). Record version and source.

## Three Kinds of Statement

| Kind | How to write it |
| --- | --- |
| Verified fact | Direct statement, no evidence tag |
| Approved target design | Direct statement, with the document saying it describes the target and its review state |
| Proposed decision | Mark the status explicitly (proposed, pending review) |

- When code differs from an approved decision, record the difference and raise a review. Do not silently pick one.
- Do not stack evidence labels in every paragraph. Collect anything not yet verified in a "Limitations and pending review" subsection at the end of "Risks and measures" (before the optional refactoring analysis), as the level templates do. Add "Confirmations needed" right after it when needed: "Confirmations needed" holds (a) in draft mode, every deferred gate question, and (b) in normal mode, only the "sync with L0" item when no parent L0 exists. Normal mode has no open gates. If the document has pending items, keep the "Risks and measures" section even where it is otherwise optional.

## Maintainer Confirmation

- If an architectural meaning, rule, or design intent cannot be confirmed from code, existing decisions, diagram legends, or the user's stated view, ask the maintainer before writing it as authoritative.
- For capability status (existing, needs refactoring, target), the maintainer's view overrides inference from code.
- Questions about status, whether to adopt optional items, and naming preference belong to the maintainer, not to an agent.

## Scope Before Writing

- Confirm deployment cardinality (per cluster, per environment, global) and which level owns cross-instance responsibilities before drafting; sync the L0 if this changes it.
- If the technology selection is not settled, write only the selection document (normal mode). In draft mode, technical architecture and later steps are drafted only when the user explicitly asks for a full draft, marked "pending selection confirmation", with logical components, and the selection gate listed under "Confirmations needed".
