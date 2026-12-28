# From a request to a testable specification

<a href="specification.md">简体中文</a> · <a href="specification.en.md">English</a>

A ticket describes the problem. Its specification gives implementers and reviewers a shared goal, scope, and acceptance criteria. Run `factory spec show APP-128` to see the current specification, open questions, and any Issue details for this ticket.

## Writing a verifiable request

Consider the order date filter in the [Codex guide](codex-guide.en.md). “Filter by date” leaves the end date ambiguous. Each of these conditions can be tested separately.

| Action | Expected result |
|---|---|
| Given orders on days 1, 2, and 3, select days 1 through 2 | Orders from days 1 and 2 appear. Day 3 is excluded |
| Set both dates to day 2 | All orders from day 2 appear, and only those orders |
| Clear the dates | The original list returns |

Orders near midnight still leave a product decision open. Which time zone determines the order date? Bring questions that change the expected outcome to clarification.

## Choosing a request type and deliverable

The `--type` option selects the questions the specification must answer. Preview a template with `factory spec template feat`. Replace the last argument with another type from the table.

| Type | Default entry | What to check |
|---|---|---|
| `feat` | `product` | User stories, scenarios and features, with each scenario listing its own acceptance criteria next to it; cross-scenario rules, non-functional constraints, overall journey acceptance and non-goals each in one place |
| `bug` | `technical` | Reproduction conditions, actual behavior, expected behavior and regression acceptance |
| `doc` | `product` | Who the readers are and what information they need |
| `refactor` | `technical` | Invariants to preserve and the regression scope |
| `research` | `product` | Research question, testable hypothesis, budget and stop condition |

A `feat` product specification contains no implementation tasks: it is organised by user stories, scenarios and features. Features have unique identifiers and scenarios refer to them by identifier, so a feature can be reused by several scenarios. A simple request may keep only one scenario and omit the cross-scenario rules, non-functional constraints and overall journey acceptance; empty sections are not rendered.

`research` is a lightweight research type: state the research question, a testable hypothesis, the budget (a time limit alone is enough) and the stop condition. A hypothesis may be written as several explanations to compare, or marked as exploratory with the reason. A research Issue is reviewed by a person, who records the conclusion (including a negative one) and closes it; it never enters a technical plan, coding or merge.

For a feature with `ui.applicable=true`, describe interactions, loading, empty results, errors, success, small screens, and accessibility. For a backend-only feature, explain the absence of a UI in `ui.reason`.

`--entry` decides who drafts first. `product` is handled by the product planner and `technical` by the technical planner. A `feat` must start with product planning, and `research` also uses the product entry. `doc` defaults to the product entry, `refactor` and technical `bug` to the technical entry, and a product-behavior `bug` may choose the product entry. `--kind` selects the [files to verify](evolution.en.md#productivity-branches-and-document-delivery). If you omit the type, software defaults to `feat` and other deliverables default to `doc`.

<a id="clarify"></a>

## What does the ticket need from me?

A ticket with `state` set to `needs-clarification` has released its worker slot. Follow these steps for CLI tickets. For requests submitted in a group, see [Orca group replies](operations.en.md#submitting-and-tracking-requirements-in-a-group).

1. Run `factory spec show APP-128`. Read `pending` for the current question. The rest of this round appears in `remaining`.
2. If asked about the order time zone, replace `QUESTION_ID` below with `pending.questionId` and adapt the answer to your project. If the question has changed, fetch the current one again.

```sh
factory spec answer APP-128 QUESTION_ID "Use the store time zone for both dates."
factory spec show APP-128
```

3. Repeat for each remaining question. A round has up to five questions. The last answer returns the ticket to `queued`. A watcher resumes automatically. For a one-shot run, repeat `factory run`. Further rounds are possible until no new questions remain.

Compare the saved answers with the latest specification. A machine can detect an updated field. A person still needs to catch a change from “store time zone” to “buyer time zone.”

## Why is there no Issue yet?

1. After drafting and clarification, an independent reviewer supplies review evidence. The demand line produces only the product specification and never generates implementation tasks. Technical tasks are produced by the development line's Technical Planner once the Issue is ready.
2. For structural errors, `spec-fix` revises the specification for another check, preserving answered fields. Each attempt allows `maxSpecRepairs` rounds, default 2, range 0 through 8.
3. In `spec-check`, an independent reviewer supplies source excerpts for each criterion. Invalid evidence leads to `held`. The fixer cannot supply missing review evidence. The `spec-gate` checks structure, acceptance coverage and evidence. Specification roles are read-only throughout. A failed gate creates no Issue.

### Before publication

After checks pass, the engine uses `issues.provider` to create an Issue before development. Omitting the setting selects `gh` (github.com). Use `glab` for gitlab.com. Single-queue projects can set `{"issues":{"provider":"none"}}` to skip publication. Pipeline projects require matching, enabled providers.

Verify `origin`, local CLI authorization, and who can see the material. The published body is rendered from the product specification sections: the ticket identifier, type, specification version and digest, then goal, scope, scenarios (each listing its own acceptance criteria directly below it), features, cross-scenario rules, non-functional constraints, overall journey acceptance, non-goals and type-specific fields. Each item of text appears in exactly one place, and a reused feature is defined once. A research Issue uses its own type marker and publishes its four research fields. GitHub and GitLab share one renderer, so the body structure is identical. The factory rejects suspected credentials, URLs, emails and private paths, naming the field path and the matched category and asking you to redact; it never silently deletes or rewrites the original text. Raw conversations and review records are never sent. Redact sensitive material before drafting. For examples, use inline scoped npm package names or a predefined placeholder such as `/tmp/<missing-dir>`. Keep actual private paths out of the ticket.

### Publication timed out or failed

After a timeout, look for a matching Issue in the target repository. The factory checks a local receipt and a remote marker to avoid duplicates. Separate clones have no shared lock. Only after ruling out remote creation may an operator move the pending receipt at `issues/<ID>.json` under the [state directory](storage.en.md).

After resolving the cause, use `factory retry APP-128` for the original blocked ticket. Create a new ticket if the specification changed. After publication, a single queue continues development. Pipeline projects stop at [`planned`](pipelines.en.md).
