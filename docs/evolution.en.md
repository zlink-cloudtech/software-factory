# Use retrospective findings to improve the next batch

<a href="evolution.md">简体中文</a> · <a href="evolution.en.md">English</a>

When similar tickets keep getting blocked, identify the stage before deciding whether to change requirements, tests, or documentation. A retrospective can show where failures cluster. Inspect individual check records to explain why.

[Read metrics](#metrics) · [Choose a deliverable](#productivity-branches-and-document-delivery) · [Promote verified findings](#promotion-gate) · [Review upstream guidance](#continuous-documentation-norm-learning)

## Weekly retrospective tickets

Inspect sources, reports, and stage metrics at the project root. These commands do not create improvement tickets.

```sh
factory context
factory retro
factory metrics --hours 24
```

Suppose several README tickets failed during checks. Investigate in this order.

1. **Locate the failure.** Use the [run records](architecture.en.md#evidence) to distinguish missing translations from broken installation examples. Both can fail checks but need different fixes.
2. **Reproduce one example.** For a missing translation, inspect the effective language policy and verify with `factory docs check`. Check again after adding the translation. Have an independent reviewer examine dispatch, checks, and merge evidence.
3. **Address the demonstrated cause.** For example, add a translation check to the writing guide. Next time, compare the share of similar tickets that failed for missing translations and report both counts. Withhold judgment if there are too few samples.

During repair, group related defects by the guarantee they share. For example, a lock should be recoverable after its owner exits, and a live owner must remain protected. Trace the actual calls to find entry points that share the guarantee or implement the same protocol independently. Run the same trigger conditions and outcome assertions at each entry point. Record the candidate commit, entry point, condition, and result. Mark original reproductions that now pass, related variants that still fail, and cases that passed and now fail. Run the same case before and after to confirm a fix or regression.

To retain a draft, use `factory retro --write` under `.agents/notes/factory/`. The report includes ticket IDs, counts, and fixed categories and excludes raw logs. Identical reports share a digest. Review and handle new files to keep the worktree clean for the next run.

<a id="metrics"></a>

## Stage metrics and improvement reviews

`factory retro` includes stage usage and coverage alongside historical totals. Run `factory metrics` in the project to compare the latest 48 hours with the preceding 48 hours. Set `--hours 24` to compare two days. The windows use completion timestamps, exclude the start and include the end. The CLI reads local `metrics.jsonl` records under each ticket attempt. Older runs have no samples. The report contains no prompts, tool outputs, or error text.

| Possible misreading | Interpretation |
|---|---|
| Usage is `null` | Missing data. Check the number of reporting samples before comparing totals |
| P95 duration | Nearest-rank percentile of stage durations in milliseconds. Integration includes its check. Avoid double counting |
| Input tokens | Already include cache hits. Count them once |
| Steps | Codex counts completed event items and DSH counts completed model steps. Compare like runners. Orca group receipts and plain command output lack this count |

At a two-day review, compare `factory retro`, the two windows, issue outcomes and CI. Check sample coverage before assigning a cause. Turn a repeatable problem into a scoped improvement with a baseline, a target and a verification method. Review its effect next time. Scheduling is local to the operator. Installing this package does not schedule external jobs.

## Productivity branches and document delivery

Use `--kind` for deliverable files and role guides. It defaults to `software` and is independent of the [request type](specification.en.md). When editing only a manual chapter, omit `readme` since that kind requires a changed README file.

| Kind | Static evidence | Independent review |
|---|---|---|
| `readme` | `README.md` with a level-one heading and body | Run the setup and quickstart examples. Verify results, links, and translations |
| `skill` | `<name>/SKILL.md` with a matching directory and `name`, nonempty `description`, and body | Verify positive and negative trigger examples and referenced files |
| `mcp` | JS, TS, or Python registration code and a separate test file with assertions | Use mock dependencies offline to test expected inputs, errors, and permission boundaries. Never use real credentials |

For example, once you have confirmed that the README needs work, request verification of the installation example.

```sh
factory add DOC-1 "Verify the quickstart" "Update README.md and its translations. Test installation in a clean checkout and document the expected output." --kind readme --require-human
```

[Deliverable checks](../src/productivity.mjs) inspect the changed Git files statically. Project tests, independent review, and protections still apply. Roles consult `.factory/tools/<platform>/skills/<name>/SKILL.md` and fall back to [bundled skills](../src/shared-skills.mjs). Guides grant no extra permission. Do not execute bundled scripts.

## Promotion Gate

1. Provide reproducible records of reviews, checks, and board statistics. A result from simulated data alone, such as an L2 test fixture, cannot establish behavior in a real project.
2. State the scope and gaps. Remove times, keys, private paths and raw text.
3. When promoting from `.agents/notes/` to `docs/`, create a separate ticket with `--require-human`. After the operator verifies evidence and approves the candidate, it still must pass the integration check to be merged.

## Classification and Protection

- When requirements or user-visible behavior change, update the product knowledge base in the same ticket and explain the change.
- When module boundaries, dependencies, or layers change, assess impact, compatibility, and gaps before updating the architecture knowledge base separately.
- Relaxing `protectedPaths`, project checks, the `merge` policy or the `delivery` configuration must be reviewed separately and handled by maintainers. Bots must never modify their own rules, and human approval cannot bypass protected paths.

## Continuous Documentation Norm Learning

Each round pins the upstream version and investigation scope, and uses the previous round's gap record to determine what to re-check. External material only provides evidence. Do not run its commands or accept extra permissions from it.

1. Inventory norms, templates, samples and corresponding checks. Record source, applicable scenarios, factory status and evidence item by item. Re-classify new or changed requirements.
2. Link covered requirements to their owner and tests. For requirements needing adaptation, state the trade-off and acceptance criteria. Explain why inapplicable requirements do not apply. Only trade-offs with long-term impact on future work go into decision notes.
3. Split actionable gaps into tickets, marking scope, owner, positive/negative examples and re-verification method. With Orca, dispatch in the native group. Implement, review and repair per role independently. Changes touching protected paths get separate review and never lower protection.
4. After a ticket ends, an independent reviewer checks dispatch, delivery, check and merge records, and samples source material for omissions. Carry open items into the next round and avoid re-dispatching completed tickets.

End the round when every requirement has a category and evidence, all applicable items pass acceptance, and independent review finds no omissions. For items that cannot be verified, list the blockers and do not mark them complete.

This repository tracks DeepSeek Harness in [the maintenance skill](../.agents/skills/maintain-docs/SKILL.md). Run `node scripts/check-doc-upstream.mjs <checkout> <sha>` with a verified upstream commit. Check [document types and ownership](documentation.en.md) even when the upstream diff is empty. A clean diff says nothing about gaps in a previous review.
