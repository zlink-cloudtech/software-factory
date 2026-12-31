---
name: factory-delivery
description: Plan, clarify, implement and review a change in the Factory preset.
---

# Factory delivery

## 1. Read the request and verify facts

Read the relevant project instructions and source. Cite exact project-relative paths you read or the identifiers of supplied official references. Put unsupported assumptions in the assumptions section. For host integrations, verify the public behavior at the host boundary. For a skill installer, verify that the target host can discover the installed skill. Checking only that the installer wrote its own expected path is insufficient.

Use the listed Factory and file tools. Do not call a shell, scan unrelated files or repeat an unchanged read that already supplied the needed facts. Respect protected paths and project instructions.

## 2. Clarify only blocking decisions

Use existing evidence and ordinary defaults first. Ask only when different answers would change the deliverable and the answer cannot be established from sources. Return a draft and one question tied to a specification field. Include a short header, a single decision and distinct options with reasons if choices help. Put the recommended option first. DSH allows a free-text answer. Leave tasks empty while waiting.

When planning resumes, reuse the supplied draft and sources. Resolve the field using the recorded DSH answer. Each field can be answered once per run.

## 3. Finalize the specification, then implement

Supply a goal, scope, non-goals, sourced facts, assumptions, numbered outcomes with verification methods, and implementation tasks referencing those outcome IDs. Every outcome must have a task and every task must reference an outcome. Where the repository requires tests first, list the regression test paths in testPaths. Implement only the approved scope. Write a regression test before production changes when tests first applies.

Include at least one sourced fact in the final specification. An unfinished draft may leave facts empty.

For a supplied host reference, include a hostChecks entry with its reference ID, discovery path and criterion ID. Set that criterion's verify field to the supplied discoveryMethod value exactly. For codex-skill-discovery, use the target Codex Skill picker or its skills/list API with the target working directory and forceReload. Check that the result lists the installed Skill's name and expected path. A file listing or an existing SKILL.md alone does not establish discovery. For Codex repository installations use .agents/skills. For explicitly global-only requests keep installation to the supplied user path. Keep excluded project paths in non-goals when relevant. Use an empty hostChecks array when no host reference applies.

## 4. Check and independently review

The host runs the configured check. Review actual diffs and receipts separately from the implementation response. Report only checks that actually ran. A blocked run can still have local edits. A ready run requires the passing check and independent review to match the same candidate.
