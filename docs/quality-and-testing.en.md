# Quality and test design

<a href="quality-and-testing.md">简体中文</a> · <a href="quality-and-testing.en.md">English</a>

This reference helps Software Factory maintainers design regression tests and assess the impact of changes. The subject is [the factory itself](architecture.en.md#context). For example, an order application's tests check whether the filter includes orders from the end date. Factory tests check whether delivery stops when an acceptance command fails, manual verification is missing, or the candidate commit changes.

[Quality goals and verification criteria](#goals) · [Test design and coverage gaps](#coverage)

<a id="goals"></a>

## Quality goals and verification criteria

Each criterion needs an observable outcome or a durable record. Start with a scenario that can proceed, change one key condition, and check both the reported state and the writes that actually occurred. The links below point to test cases. A build verdict requires results from a run against that commit.

### Functional correctness and traceability

| Goal | Normal scenario | Counterexample and expected result |
| --- | --- | --- |
| Preserve requirements | The [planning tests](../test/planning.test.mjs) have the technical planner add tasks to a clarified specification and check the original goal and acceptance criteria | Have the repair role rewrite an answered field or the technical planner replace the acceptance criteria. Planning must reject that output |
| Merge only the tested combination | The [single-queue tests](../test/engine.test.mjs) develop two independent changes concurrently and check that a dependent ticket sees both results | Pass the candidate check and fail the integration test. The ticket should be `held`, and the change must stay out of the base |
| Restrict approval to the current candidate | The [approval tests](../test/merge-engine.test.mjs) record a human decision and check the candidate commit and integration result after restart | Move the candidate branch, change policy, or remove the human receipt after approval. The engine must prevent the old approval from advancing the base |

[Per-criterion acceptance](architecture.en.md#acceptance) also requires testing reviewer claims separately from observed results. The [pipeline tests](../test/pipelines.test.mjs) use two acceptance criteria. Even if the reviewer marks both as verified, an exit code of 1 from the command for `AC1` must produce `acceptance-failed`. Manual confirmation cannot replace this command. After the command passes, `AC2` must remain on the missing list until a confirmation is recorded. The test uses a simulated operator identity and supplies the confirmation programmatically, then checks that the gate returns `verified`. Moving the base should invalidate the earlier evidence. The test exercises neither an interactive terminal nor the customer environment.

### Isolation and permissions

- **Role permissions.** The [invocation tests](../test/invoke.test.mjs) use stand-in processes to capture Codex and DSH arguments. Implementation and code repair should receive `workspace-write`. A separate test uses the `command` runner to read `FACTORY_PERMISSION` and verify that the `repair` role receives `read-only` for `spec-fix`. Both tests verify the permissions requested by the factory. Host enforcement needs separate verification.
- **Installation scope.** The [installation tests](../test/install.test.mjs) compare the preview with the files actually written. A preview should leave the directory unchanged. Reinstalling with the same inputs should produce no changes. If a managed file has local edits, the installer must stop before overwriting it.
- **Query privacy.** The [Web tests](../test/web.test.mjs) read tickets through the [read-only interface](architecture.en.md#interfaces) and check that responses include summaries and exclude private evidence and paths. A disallowed host header should produce 403. A write request to an allowed local address should produce 405.

### Consistency under concurrency and recovery

The [scheduler tests](../test/scheduler.test.mjs) have multiple processes compete for the same job and check that only one lease is valid at a time. Expiring a lease should move the job to `quarantined`. After reassignment, the old token must fail to submit a candidate, and the old assignment number must be invalid for manual recovery. Check the current owner and result in the scheduler record.

The [delivery tests](../test/delivery.test.mjs) simulate a timeout after GitHub receives a request to merge an existing PR. Repeated scans should report `reconciling` until the platform confirms the merge, then return the matching merge commit. The simulated platform's write log must contain exactly one `PUT /pulls/7/merge` across the scenario. This catches duplicate writes even when the state after [recovery](architecture.en.md#recovery) looks correct.

<a id="coverage"></a>

## Test design and coverage gaps

### Selecting regression tests for a change

Start with the inputs and outputs of the changed module. Follow the [module relationships](architecture.en.md#components) to select a scenario that consumes its output. For a merge policy change, first check which diffs require human confirmation, then verify that the engine prevents an unapproved candidate from entering integration when confirmation is required.

| Layer and change | Scenario and isolation | What to check |
| --- | --- | --- |
| Rules and data validation | The [merge policy tests](../test/merge-policy.test.mjs) supply settings, paths, and line counts directly, covering defaults, boundary values, and invalid input | Compare the human confirmation flag and reasons. Invalid configuration should be rejected |
| Files and storage | The [worktree tests](../test/workspace.test.mjs) use temporary Git repositories and a stand-in Orca command. The [migration tests](../test/storage.test.mjs) prepare a legacy queue and multiple attempts in an isolated directory | Preserve worktrees with uncommitted changes. After migration and backup, compare tickets, event order, and evidence files |
| Local services and distributed execution | The [Web tests](../test/web.test.mjs) send HTTP requests to a local service. The [distributed tests](../test/distributed.test.mjs) exchange candidates over loopback between two independent clones with simulated roles and hosting services | Check response fields and access restrictions. Commit objects must match across clones. Only the scheduler host publishes, and failed verification there must prevent publication |
| End-to-end CLI | The [end-to-end test](../test/e2e.test.mjs) runs the real CLI in a temporary Git repository with the legacy file backend, simulated roles, and remote Issue registration disabled. The first check fails and triggers a repair | Check exit codes, ticket state, implementation and repair commits, stage evidence, merged file content, and worktree cleanliness |

From the repository root, the following command targets merge policy and engine regressions.

```sh
node --import ./test/isolated-home.mjs --test test/merge-policy.test.mjs test/merge-engine.test.mjs
```

The [preload script](../test/isolated-home.mjs) points `FACTORY_HOME` at a temporary directory and removes it on process exit to keep test projects out of the developer's project catalog. This setting isolates factory storage only.

Review skipped cases separately in the full suite. For example, the distributed tests skip some operator scenarios if `FACTORY_ROLE` or `FACTORY_WORKER` is present. This condition does not apply to the two targeted tests above. The [native Codex activation test](../test/activate.test.mjs) and [DSH plugin discovery test](../test/dsh.test.mjs) require explicit opt-in through `FACTORY_TEST_CODEX=1` and `FACTORY_TEST_DSH=1`, respectively.

### Local checks and continuous integration

The [project scripts](../package.json) use `npm test` to preload the same isolation script and run `test/*.test.mjs`. The `npm run check` command builds the platform bundles first, then runs that suite. The [separate static checks](../scripts/lint.mjs) run through `npm run lint` and check JavaScript syntax, trailing whitespace, and final newlines.

The [CI workflow](../.github/workflows/ci.yml) runs for PRs, merge group checks, and pushes to `main` across combinations of Ubuntu and macOS with Node.js 22 and 24. Each job checks document governance first, passing `--base` when a valid base is available. It then prepares `sqlite3`, runs `npm run check`, previews the package, and creates an npm tarball. The [Lint workflow](../.github/workflows/lint.yml) runs separately on Ubuntu with Node.js 22. Review results by job and step. If an earlier step fails, subsequent steps that did not run provide no verification.

**Current blockers in documentation checks.** The `factory docs check` command reports two empty operations guides and broken links to their anchors on line 15 of both language versions of the rejected decision note `2026-12-27-model-votes`. The [documentation tests](../test/docs.test.mjs) require pairing checks to return no issues. The [reference tests](../test/doc-references.test.mjs) also read the currently missing `docs/.factory-pages.json` directly. The [general reference checker](../src/doc-references.mjs) skips manifest validation if the file is absent.

### Missing evidence

- **Metrics awaiting design.** [Stage statistics](../src/metrics.mjs) calculate duration percentiles and usage sample coverage. The workflows above set no gates for throughput, end-to-end latency, or code coverage. Using these measures for acceptance would require representative workloads, measurement environments, and thresholds.
- **Live verification still needed.** The stand-in and loopback tests above cannot establish sandbox enforcement by actual runners, correct dispatch in native Orca groups, or recovery of a cross-host TLS deployment after a network outage. Branch protection, queue behavior, and account permissions also require verification on the target hosting platform. Simulated receipts establish only how the factory handles the supplied inputs.
