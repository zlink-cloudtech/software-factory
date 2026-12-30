# Chapter Design, Review, and Repair

## Contents

- [Roles](#roles)
- [Chapter Loop](#chapter-loop)
- [Blocked Reviews](#blocked-reviews)
- [Loop Back](#loop-back)
- [Draft Mode](#draft-mode)
- [Content and Layout Loops](#content-and-layout-loops)

## Roles

| Role | Responsibility |
| --- | --- |
| Main agent | Researches or delegates fact gathering, designs the chapter, and runs the loop. Tracks the evidence and dependencies behind each conclusion. |
| Review subagent | Reads the current output and evidence, checks the chapter criteria, and returns a pass or findings requiring change with locations and reasons. Works read-only. |
| Repair subagent | Addresses findings in the document and related artefacts. Records each fix or the evidence for disputing a finding, and flags anything that needs a design decision. |
| Maintainer | Resolves decisions reserved for the owner when the existing requirements and decisions leave them open. |

Launch a new independent subagent for every review and for every repair. Start each in a fresh context. A review and its repair use different subagents, all separate from the main agent. Give each the current artefact paths, evidence, and relevant criteria. Give the repair subagent the review findings and give the next reviewer the resulting changes and findings to verify.

## Chapter Loop

1. **Design.** The main agent drafts one chapter or discrete design step using the latest evidence and reviewed conclusions it depends on.
2. **Review.** Run the applicable document, level, and diagram checks before each round. Resolve script errors and give the checker output to a new review subagent. Use `--partial` for L0 and L1 chapter reviews and run the full checks at wrap-up. The review subagent checks the chapter criteria, evidence, and consistency with upstream and downstream conclusions.
3. **Repair.** If changes are required, launch a new repair subagent. It fixes the findings and reports any impact on other chapters. If a finding requires a design change, the main agent decides the revised design and briefs the repair subagent. Once repair is complete, return to review with a new subagent. A disputed finding stays open until a new reviewer accepts the evidence for closing it.
4. **Advance.** When a fresh reviewer passes the latest output, record the result and continue immediately to the next chapter. A passing first review needs no repair round. Progress reports are informational.

Update "Risks and measures" as evidence changes. At wrap-up, run the applicable completion checks and return any findings to the chapter that owns the affected conclusion.

## Blocked Reviews

- If rounds stall or a finding returns, diagnose the underlying evidence or design gap, then run the loop on the revised output. Escalate when progress needs a maintainer decision or input that the agents cannot obtain. Continue independent work where possible and keep the affected chapter pending.
- Reuse decisions already recorded or communicated. Ask only about unresolved decisions reserved for the maintainer, such as adoption of an optional capability or selection of a base technology. Keep work that depends on the answer provisional or pending.
- If a fresh review or repair subagent is unavailable, record the missing step and keep the affected chapter pending. Local checks can still surface issues while independent review is outstanding.

## Loop Back

A pass applies to the chapter as reviewed with the evidence available at that time. Later research, review findings, baseline changes, or maintainer feedback can invalidate earlier conclusions.

1. Identify the earliest affected chapter and the conclusions that depend on it. Include affected parent or child levels, diagrams, and decisions. For example, an L1 discovery that changes a subsystem boundary can require a correction in L0.
2. The main agent revisits the earlier design using the new evidence. Run the chapter loop again on the revised output with a fresh review subagent and fresh repair subagents for any findings.
3. Recheck dependent chapters against the revised conclusion. Update and independently review any affected text, diagrams, or decisions, including chapters that previously passed. Work in dependency order and resume the interrupted chapter from the corrected conclusions.

## Draft Mode

Use when the user explicitly asks for a skeleton or provisional draft. Run the same chapter loop in order and record open decisions and supporting artefacts when they are deferred.

- Mark the document with the line `**Status: Draft**` on its own line directly under the title. The checker also accepts these line-start forms before the first `##` heading: `Status: Draft`, `**Status:** Draft`, `Status: **Draft**`, `**Draft**`, `Draft.` and `> Draft:`, with `**`, `__`, `*` or `_` emphasis and an optional trailing qualifier such as `(not confirmed)` or `— gates open`. A bare `Draft:` line counts only inside a blockquote, so a glossary line such as "Draft: an order not yet submitted." is ignored. It ignores prose such as "Draft orders are created by...".
- Include "Confirmations needed" directly after "Limitations and pending review" inside "Risks and measures". List deferred decisions or state that none are pending. In normal mode, use it for "sync with L0" when no parent L0 exists.
- Keep image links for diagrams not yet drawn and list them under "Confirmations needed". Run the document and diagram checkers with `--draft` and pass their warnings to the reviewer. Missing exports keep diagram review and completion pending.
- Keep unverified facts, including fictional or unpinned `code_baseline` entries and unverifiable research, in "Limitations and pending review".

## Content and Layout Loops

When an artefact needs both content and layout review, the main agent drafts it from verified research. Run the chapter loop on content first, checking coverage, placement, naming, and status. Then run the layout loop from the diagram-style skill on the exported PNG. If layout work changes the meaning, reopen content review as well. Continue after both reviews pass.
