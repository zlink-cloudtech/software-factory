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
| `feat` | `product` | User and problem, scenario, priority, constraints, assumptions, success measures, user journey, and recovery |
| `bug` | `technical` | Reproduction steps and the difference between actual and expected results |
| `doc` | `product` | Audience, document, and what readers can do afterward |
| `refactor` | `technical` | Behavior to preserve and regression coverage |

For a feature with `ui.applicable=true`, describe interactions, loading, empty results, errors, success, small screens, and accessibility. For a backend-only feature, explain the absence of a UI in `ui.reason`.

Use `--entry` to choose who drafts first. The product planner handles `product` and the technical planner handles `technical`. A `feat` must start with product planning. Use `--kind` to select the [files to verify](evolution.en.md#productivity-branches-and-document-delivery). If you omit the type, software defaults to `feat` and other deliverables default to `doc`.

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

1. After drafting and clarification, `tech` maps tasks to acceptance criteria, preserving the goals and criteria.
2. For structural errors, `spec-fix` revises the specification for another check, preserving answered fields. Each attempt allows `maxSpecRepairs` rounds, default 2, range 0 through 8.
3. In `spec-check`, an independent reviewer supplies source excerpts for each criterion. Invalid evidence leads to `held`. The fixer cannot supply missing review evidence. The `spec-gate` checks structure, coverage, evidence, and answers. Specification roles are read-only throughout.

### Before publication

After checks pass, the engine uses `issues.provider` to create an Issue before development. Omitting the setting selects `gh` (github.com). Use `glab` for gitlab.com. Single-queue projects can set `{"issues":{"provider":"none"}}` to skip publication. Pipeline projects require matching, enabled providers.

Verify `origin`, local CLI authorization, and who can see the material. Publication includes the ticket identifier, type, digest, and content from `goal`, `scope`, `nonGoals`, `tasks`, and `acceptance`. The factory rejects suspected credentials and private paths and excludes raw conversations and review records. Redact sensitive material before drafting. For examples, use inline scoped npm package names or a predefined placeholder such as `/tmp/<missing-dir>`. Keep actual private paths out of the ticket.

### Publication timed out or failed

After a timeout, look for a matching Issue in the target repository. The factory checks a local receipt and a remote marker to avoid duplicates. Separate clones have no shared lock. Only after ruling out remote creation may an operator move the pending receipt at `issues/<ID>.json` under the [state directory](storage.en.md).

After resolving the cause, use `factory retry APP-128` for the original blocked ticket. Create a new ticket if the specification changed. After publication, a single queue continues development. Pipeline projects stop at [`planned`](pipelines.en.md).
