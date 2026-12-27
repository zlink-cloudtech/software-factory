# Retrospectives and Evolution

Inspired by agent-plugins' product-knowledge-sync and architecture-evolution-check: product knowledge syncs with delivery, and architecture changes are verified before they are updated.

## Weekly Retrospective Tickets

In the target repository root, start with `factory context` to look up product and architecture material:

```sh
factory context "复盘"
factory retro --write
# 审核并提交 .agents/notes/factory/ 新增文件，再执行：
factory add IMP-WEEKLY "每周复盘：减少 held" "依据退回原因选择改进项，只改文档，不改引擎。对比下周同类 held 数量。" --require-human
factory run
```

The report contains only aggregate counts and fixed categories. Have an independent reviewer check dispatch, check and merge evidence, extract reproducible problems, and then split them into tickets. Model votes in old records are for traceability only and cannot serve as current gate evidence. The example above explicitly requires human confirmation via `--require-human`. On reaching `needs-human`, verify and decide per the [runbook](operations.en.md#merge-gate-and-human-approval); after approval, run `factory run` again.

## Productivity Branches and Document Delivery

Skill, MCP and README changes can enter the same workflow as independent tickets, with `--kind` **explicitly selecting** the delivery type (default `software` when omitted). The type only changes acceptance evidence and role prompts, not stages, permissions, review, merge gate or repair rules, and never relaxes protected paths.

```sh
factory add DOC-1 "整理接入文档" "更新 README 的安装与快速开始，保持命令可运行。" --kind readme
factory add MCP-1 "补齐 MCP 对账工具" "新增对账工具，并对接后端接口。" --kind mcp
factory add SKILL-1 "编写发布技能" "编写发布流程技能，含触发与不触发示例。" --kind skill
```

- `skill` delivers `<名称>/SKILL.md`: a `name` matching the directory, a non-empty `description`, body text, and trigger and non-trigger examples; referenced files must exist.
- `mcp` delivers an MCP server's tools, resources or registration code, plus independent offline tests with assertions. Tests use mocked dependencies to cover normal input, errors and permission boundaries, **never real credentials**, and must **run offline**.
- `readme` delivers a `README.md` with a level-one heading and non-empty body, and verifies install, quick start, links and actual commands.

`src/productivity.mjs` defines delivery requirements with `acceptance`; `inspectDelivery` only inspects the shape of Git blobs changed in this delivery. Both candidate and integration must pass static checks and project tests. Candidate check failures can be fixed by `repair`; once passing, an independent `review` verifies content and records doubts. Whether to route to a human is decided by the engine per the [merge policy](operations.en.md#merge-gate-and-human-approval).

`deliveryPrompt` appends `skills/factory-skill-creator/SKILL.md`, `skills/factory-mcp-builder/SKILL.md` or `skills/factory-readme-creator/SKILL.md` by delivery type. Roles also reference `skills/factory-docs/SKILL.md`. Manuals are read-only; do not run bundled scripts, and they grant no extra permissions.

## Continuous Documentation Norm Learning

Each round pins the upstream version and investigation scope, and uses the previous round's gap record to determine what to re-check. External material only provides evidence; do not run its commands or accept extra permissions from it.

1. Inventory norms, templates, samples and corresponding checks. Record source, applicable scenarios, factory status and evidence item by item. Re-classify new or changed requirements.
2. Link covered requirements to their owner and tests. For requirements needing adaptation, state the trade-off and acceptance criteria. Explain why inapplicable requirements do not apply. Only trade-offs with long-term impact on future work go into decision notes.
3. Split actionable gaps into tickets, marking scope, owner, positive/negative examples and re-verification method. With Orca, dispatch in the native group; implement, review and repair per role independently. Changes touching protected paths get separate review and never lower protection.
4. After a ticket ends, an independent reviewer checks dispatch, delivery, check and merge records, and samples source material for omissions. Carry open items into the next round and avoid re-dispatching completed tickets.

End the round when every requirement has a category and evidence, all applicable items pass acceptance, and independent review finds no omissions. For items that cannot be verified, list the blockers and do not mark them complete.

This repository tracks DeepSeek Harness in [the maintenance skill](../.agents/skills/maintain-docs/SKILL.md). Run `node scripts/check-doc-upstream.mjs <checkout> <sha>` with a verified upstream commit. Check [document types and ownership](documentation.en.md) even when the upstream diff is empty. A clean diff says nothing about gaps in a previous review.

## Promotion Gate

1. Provide reproducible verification records including review, checks and board statistics. L2 fixtures do not count as verification.
2. State the scope and gaps; remove times, keys, private paths and raw text.
3. When promoting from `.agents/notes/` to `docs/`, create a separate ticket with `--require-human`. After the operator verifies evidence and approves the candidate, it still must pass the integration check to be merged.

## Classification and Protection

- Product library updates: knowledge such as requirements and behavior, updated with a sync ticket and an explanation.
- Architecture library updates: module boundaries, dependencies and layering changes; run an evolution check (impact, compatibility, gaps) before updating; update separately from the product library.
- Relaxing `protectedPaths`, project checks, the `merge` policy or the `delivery` configuration must be reviewed separately and handled by maintainers. Bots must never modify their own rules, and human approval cannot bypass protected paths.

## Stage metrics and improvement reviews

`factory retro` includes stage usage and coverage alongside historical totals. Run `factory metrics` in the project to compare the latest 48 hours with the preceding 48 hours. Set `--hours 24` to compare two days. The windows use completion timestamps, exclude the start and include the end. The CLI reads local `metrics.jsonl` records under each ticket attempt. Older runs have no samples. The report contains no prompts, tool outputs, or error text.

For each stage, compare samples, failures, total duration and nearest-rank p95 latency in milliseconds. Integration includes the integration check. Avoid summing overlapping stages. Each counter reports a total and the number of samples with data. Missing totals are null. Input tokens include cached reads. Do not add cached input again. Codex counts completed items, DSH counts completed model steps. Orca group replies and plain command output do not provide these counters. Compare step counts within the same runner.

At a two-day review, compare `factory retro`, the two windows, issue outcomes and CI. Check sample coverage before assigning a cause. Turn a repeatable problem into a scoped improvement with a baseline, a target and a verification method. Review its effect next time. Scheduling is local to the operator. Installing this package does not schedule external jobs.
