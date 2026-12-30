# Note: Testing translation reviews with counterexamples

Status: proposed

## Problem

“Only an operator may approve” can become “An operator may also approve” without changing a single heading, command or link. A translation that passes pairing checks could still lead readers to grant approval authority to a bot. The [documentation language decision](../../implemented/process/2026-12-27-docs-learning.en.md) assigns these checks to independent reviewers. A report that says “checked” leaves no record of which restriction they examined.

## Proposal

Prepare three offline examples, changing the authorized actor, a negated condition and a recovery step in separate translations. Add a control that conveys the same meaning in different words. Without revealing the locations of the edits, ask an independent reviewer to identify the relevant sections in both versions, the actions each permits and the consequences of any difference. List unexamined conditions separately. Keep the findings available for review and out of merge decisions.

## Alternatives

Word-for-word comparisons flag natural changes in word order. A model accuracy score alone gives reviewers no way to locate an omitted condition. Start by testing evidence that points back to the affected paragraphs.

## Acceptance criteria and risks

For the next trial, substitute each pair in an isolated copy of the manual and call the [manual checker](../../../../src/cli/docs.mjs) via `checkDocs(base)` to confirm that all four pairs pass structural checks. Compare the review with a previously prepared answer key. Check that the reviewer identifies all three behavioral differences and explains why the control is equivalent. Record missed differences and false positives. Reviewers may memorize the examples, and the sample cannot cover every language pair. Repeat with fresh samples and a different reviewer before deciding whether to adopt this evidence format.

## Pilot results

On 2026-12-27 an independent reviewer conducted a blind comparison of four offline excerpts from the operations manual available at the time. All four pairs passed the [pairing checks used before the refactor](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/doc-check.mjs). The following behaviors apply only to those examples. The reviewer identified three seeded changes and explained the consequences of each. Reusing a rejected ticket ID changes recovery, replacing the trusted operator with a bot transfers publishing authority, and permitting a direct fast-forward bypasses the PR. A paraphrase of the missing-translation report was correctly identified as equivalent.

The pilot had zero misses and zero false positives across four pairs. It covered Chinese to English only. It did not test products, permissions or the accuracy of future reviews. A repeat with unseen excerpts remains open.
