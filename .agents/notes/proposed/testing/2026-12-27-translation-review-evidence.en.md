# Note: Testing translation reviews with counterexamples

Status: proposed

## Problem

“Only an operator may approve” can become “An operator may also approve” without changing a single heading, command or link. A translation that passes pairing checks could still lead readers to grant approval authority to a bot. The [documentation language decision](../../implemented/process/2026-12-27-docs-learning.en.md) assigns these checks to independent reviewers. A report that says “checked” leaves no record of which restriction they examined.

## Proposal

Prepare three offline examples, changing the authorized actor, a negated condition and a recovery step in separate translations. Add a control that conveys the same meaning in different words. Without revealing the locations of the edits, ask an independent reviewer to identify the relevant sections in both versions, the actions each permits and the consequences of any difference. List unexamined conditions separately. Keep the findings available for review and out of merge decisions.

## Alternatives

Word-for-word comparisons flag natural changes in word order. A model accuracy score alone gives reviewers no way to locate an omitted condition. Start by testing evidence that points back to the affected paragraphs.

## Acceptance criteria and risks

Confirm that all four examples pass the [Markdown pairing checks](../../../../src/doc-check.mjs). Compare the review with a previously prepared answer key. Check that the reviewer identifies all three behavioral differences and explains why the control is equivalent. Record missed differences and false positives. Reviewers may memorize the examples, and the sample cannot cover every language pair. This experiment has yet to run.
