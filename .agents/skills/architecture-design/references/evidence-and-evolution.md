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
- Do not stack evidence labels in every paragraph. Collect anything not yet verified in a "Limitations and pending review" subsection at the end of "Risks and measures" (before the optional refactoring analysis), as the level templates do. In draft mode add "Confirmations needed" right after it and list deferred decisions or state that none are pending. In normal mode use it for "sync with L0" when no parent L0 exists. If the document has pending items, keep the "Risks and measures" section even where it is otherwise optional.

## Owner Decisions

- Use code, existing decisions, diagram legends, and the user's stated view to establish facts and design intent. Mark unverified items as pending. Consult the maintainer when authoritative intent is needed and the available evidence leaves it open.
- For capability status (existing, needs refactoring, target), apply recorded maintainer decisions and verify against the code baseline. Raise unresolved status, optional adoption, or naming decisions only when they affect the design.

## Scope Before Writing

- Establish deployment cardinality (per cluster, per environment, global) and which level owns cross-instance responsibilities from the requirements and prior decisions. If the scope changes, revisit the affected L0 chapters.
- When technology selection still requires an owner decision, resolve it before relying on that selection in the normal L1 workflow. For a full provisional draft requested by the user, use logical components, mark the dependent design as pending selection, and record the decision under "Confirmations needed".
