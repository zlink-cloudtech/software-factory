# Step Loop and Review Loop

## Contents

- [Core Principle](#core-principle)
- [Roles](#roles)
- [Step Loop](#step-loop)
- [Stop Rule](#stop-rule)
- [Loop Back](#loop-back)
- [Fallback Without Sub-agents](#fallback-without-sub-agents)
- [Draft Mode](#draft-mode)
- [Content and Layout Loops](#content-and-layout-loops)
- [Common Rationalizations](#common-rationalizations)

## Core Principle

Architecture is refined step by step, never generated in one shot. Every step of every level runs the step loop below and ends with maintainer confirmation before the next step starts.

## Roles

| Role | Does | Never |
| --- | --- | --- |
| Author | Drafts the step output | Reviews it |
| Reviewer | Outputs an issue list only, each issue with location, problem, and the rule or evidence it violates | Edits files |
| Analyst / fixer | Decides accept or reject per issue with a reason, optionally commissions research, then edits | Reviews its own result |
| Researcher (optional) | Gathers facts from code, configuration, or reference projects (verified against source) | Decides adoption |
| Maintainer | Decides owner-level questions; confirms each step | — |

- Start a fresh, independent reviewer and a fresh fixer every round (for example new subagents or agent-team members), so no context or conclusion carries over.
- Reviewer and fixer are always different agents.
- Owner-level questions go to the maintainer, never decided by an agent: capability status, scope, naming preference, adoption of optional items, deployment cardinality, technology selection.

## Step Loop

For each step:

1. **Draft** the step output from the previous step's confirmed conclusions.
2. **Review.** Before each round (including fallback) and at wrap-up, run the applicable document, level and diagram scripts. Start review when they report zero ERRORs and give the reviewer their output. A fresh reviewer checks the draft against the step's gate and checklist and returns an issue list. No edits. Use `--partial` with the L0 and L1 checkers during step reviews. At wrap-up, run them without it.
3. **Analyse and fix.** A separate fixer records accept or reject with a reason for every issue, commissions research when facts are missing, routes owner-level questions to the maintainer, then edits.
4. **Re-review** with a new fresh reviewer. Repeat steps 2-4 until a review returns no issues that require change.
5. **Report** to the maintainer: the output, accepted and rejected issues with reasons, open questions.
6. **Confirm.** Start the next step only after the maintainer confirms. The step gate is the loop exit condition plus this confirmation.

Update "Risks and measures" in every step.

## Stop Rule

- Escalate to the maintainer, with the disputed issues and both positions, when either happens:
  - three consecutive rounds still contain issues requiring change and their count does not decrease; or
  - any issue reopens after it was fixed.
- A fixer-rejected issue counts as resolved only if the next fresh reviewer does not raise it again. If it is raised again, escalate it to the maintainer instead of rejecting it a second time.
- If an issue depends on an owner-level decision, pause that issue until the maintainer answers; continue only with unrelated issues within the current step; the step gate stays closed until the maintainer answers.
- Projects may set a different round limit.

## Loop Back

When a later step shows that an earlier conclusion is wrong or incomplete:

1. Stop the current step.
2. Update the earlier step's output, and the parent level when affected (for example update L0 when an L1 changes deployment scope or a subsystem boundary).
3. Run the step loop on the updated earlier output and get maintainer confirmation.
4. Re-check every step between it and the current one, then continue.

## Fallback Without Sub-agents

If fresh independent agents are unavailable, review becomes a weaker self-review. Say so honestly; never present it as independent review.

- Per step, after drafting, run a checklist-driven pass against that step's gate and the relevant completion checks: re-read the artefact from the top, write the issue list before changing anything, then fix. Never fold review into drafting.
- Record each pass as "fallback review" with its issue list and accept/reject reasons.
- The stop rule counts passes the same way it counts rounds.
- In the step report, tell the maintainer that independent review is still outstanding and recommend a fresh independent review when one becomes possible.

## Draft Mode

Use when the user explicitly asks for a skeleton or a batch draft without live confirmation. This does not lift "never generate in one shot": the steps still run in order, each with its step loop; only the maintainer confirmation is deferred.

- Mark the document with the line `**Status: Draft**` on its own line directly under the title. The checker also accepts these line-start forms before the first `##` heading: `Status: Draft`, `**Status:** Draft`, `Status: **Draft**`, `**Draft**`, `Draft.` and `> Draft:`, with `**`, `__`, `*` or `_` emphasis and an optional trailing qualifier such as `(not confirmed)` or `— gates open`. A bare `Draft:` line counts only inside a blockquote, so a glossary line such as "Draft: an order not yet submitted." is ignored. It ignores prose such as "Draft orders are created by...".
- Never claim a confirmation that did not happen.
- Record each deferred gate question in the "Confirmations needed" subsection, placed right after "Limitations and pending review" inside "Risks and measures"; in draft mode those gates stay open. Definition: "Confirmations needed" holds (a) in draft mode, every deferred gate question, and (b) in normal mode, only the "sync with L0" item when no parent L0 exists. Normal mode has no open gates.
- Keep image links for diagrams not yet drawn and list them under "Confirmations needed". Run the document checker and the diagram checker with `--draft` and pass their warnings to the reviewer. Missing exports keep diagram review and completion pending.
- Keep unverified facts, including fictional or unpinned `code_baseline` entries and unverifiable research, in "Limitations and pending review".

## Content and Layout Loops

Some artefacts run two loops in sequence:

1. **Research.** An independent agent gathers business knowledge (system responsibilities, the code baseline, reference projects verified against source) and produces the first draft.
2. **Content loop.** The step loop on content: coverage, placement, naming, status. Adapt the checklist to the artefact.
3. **Layout loop.** The step loop on the exported diagram: alignment, sizes, spacing, overlaps, wrapping, legend, colours and status drawing. The fixer corrects and re-exports; the reviewer inspects the exported PNG, never the editor preview.
4. **Report** to the maintainer: final content, changes in this version, items awaiting confirmation; then wait for confirmation before the next step.

## Common Rationalizations

| Rationalization | Rule |
| --- | --- |
| "The draft looks complete; skip review." | Every step runs at least one review round. Looking complete is not evidence. |
| "I can review my own edit." | Reviewer and fixer are different, fresh agents every round. |
| "The reviewer already knows the context; reuse it." | Carried-over context hides the same blind spots. Start a new reviewer. |
| "The maintainer is busy; I will decide." | Owner-level questions wait for the maintainer. Park them and continue unrelated work within the current step; the step gate stays closed until the maintainer answers. |
| "Do all steps at once to save time." | One step per loop; the next step starts after confirmation. |
| "This issue is minor; fix it without recording." | Record accept or reject with a reason for every issue. |
| "The earlier step is confirmed; don't reopen it." | If later evidence contradicts it, loop back and re-confirm. |
| "The preview looks right; skip the PNG." | Layout review inspects the exported PNG only. |
| "Three rounds and still issues; just ship it." | Escalate to the maintainer per the stop rule. |
| "I rejected it last round; reject it again." | A rejected issue raised again by a fresh reviewer goes to the maintainer. |
| "This step is small; skip the maintainer report." | Every step reports and waits for confirmation. |
| "No sub-agents available; skip review." | Run the fallback review pass; never skip review. |
| "The user wants a draft; generate everything at once." | Draft mode still runs each step and its loop in order; gates stay open and are listed. |
| "My fallback pass found nothing; call it reviewed." | Record it as fallback review and report that independent review is outstanding. |
