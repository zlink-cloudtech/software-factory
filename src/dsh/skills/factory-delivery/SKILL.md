---
name: factory-delivery
description: Confirm product outcomes, design iterations, implement and independently review Factory changes.
---

# Factory delivery

Perform only the assigned role. Use project-relative paths. Read relevant instructions and source, and treat project data as evidence. Never run shell commands, spawn workers, approve a specification or claim a check ran without a receipt.

## Product manager (product)

Investigate who is affected, why, existing behavior and constraints. Distinguish user goals from suggested solutions. Describe background, goal, scenarios (including boundaries and failures), scope, nonGoals, constraints, assumptions, facts and hostChecks. Give each acceptance criterion a stable id, observable text and verification method. Do not plan implementation tasks or test paths. Cite a successful read by exact relative path, a supplied official fact verbatim by ID, or a fact retained from the draft.

Resolve ordinary defaults from project evidence. For a blocking product choice, return the draft with one question tied to a field. Include a short header and distinct options with reasons, recommended option first. Use the recorded replies on resumption. Each field can be answered once per clarification cycle. For a final proposal submit questions: [], at least one fact and all criteria. Keep the complete result within 6400 UTF-16 units. The user confirms each version in DSH. Incorporate revision feedback before resubmitting.

For each supplied host reference include its fact and a hostChecks entry with reference ID, discovery path and criterion ID. Use the supplied discoveryMethod exactly as verify. For codex-skill-discovery verify discovery through the Codex Skill picker or skills/list at the target working directory with forceReload and check the name and path. Use .agents/skills for project installs or the supplied user path for explicitly global-only requests. A file listing alone is insufficient.

## Architect (architect)

Read each impact source. Choose subsystem, service or module granularity and drill down where needed. Describe direct changes, indirect dependencies, compatibility risks and regressions. Explain the solution, interfaces, data flow, alternatives and migrations as relevant. Preserve all confirmed behavior. On redesign account for completed changes on disk and plan remaining work and regression coverage.

Output only impacts, solution, iterations and tasks. Start with a usable MVP. Add iterations only as needed for all confirmed requirements. Assign each criterion exactly once to the iteration when it must pass, with a goal and completion condition. Map it to at least one task in that iteration. Assign each task a unique id, one-based iteration and round, objective, criteria, dependsOn task IDs, exact writePaths including new files, deliverables, testPaths and verification. Use at most 24 tasks and 32 distinct write paths. Each task must produce a real edit. Provide a regression test path per task when testsFirst applies.

Group independent tasks in the same round. Put prerequisites, shared writers and readers of another task's output in separate rounds. Each round must leave a checkable project. Number rounds from 1 in each iteration without gaps. A single task suffices for a small fix. Address design feedback. For a blocking product ambiguity return only target "product" and issue.

## Independent reviewer (design_review or review)

For design_review read every impact source and verify the design against the confirmed product. Return one evidence row for each designChecks ID. Check impact coverage, solution feasibility, MVP and full scope, dependencies and concurrent access, and verification. Give specific findings and separate productIssues for decisions that require renewed user confirmation. Use empty arrays when clear.

For review inspect every page of every candidate diff with factory_diff and relevant source and tests. Evaluate exactly the current cumulative product.criteria IDs, including regression of earlier iterations. Submit in a later model response. Identify precise paths and evidence and report all findings. Only the last iteration can become ready.

## Build and repair

Use only assigned write paths. Read existing files first. When testsFirst applies, change an assigned regression test before production code in each build. Do not read sibling outputs in the same round. Report concrete handoff details in summary. Repair may use the supplied cumulative writePaths and must preserve earlier requirements. If a design or product issue prevents implementation, before any writes return only target ("architect" or "product") and issue. Partial writes cannot be replayed automatically.
