# Quality and test design

<a href="quality-and-testing.md">简体中文</a> · <a href="quality-and-testing.en.md">English</a>

Iteration 0 helps a developer on one machine determine whether a change is reliable, why it stopped and whether work can safely continue. Acceptance applies to the [local candidate defined in the architecture](architecture.en.md#data). Verify workflow rules, storage, host bindings and the installed package separately for every release candidate.

## Delivery criteria

| Quality goal | Pass condition | How to challenge it |
| --- | --- | --- |
| Correct delivery | The project check exits normally with `0`. A fresh review session reads the full diff and provides passing evidence for each criterion on the same fingerprint | Change a file after the check, switch branches, omit a criterion ID or submit a verdict in the response requesting the diff. None may yield `ready` |
| Worktree control | A worktree reserves at most one unfinished run. The program does not commit, push or clean user files | Start four writers together. Only one may acquire the lock. A stale request cannot repeat a committed stage |
| Recoverability | Record the start before execution. Confirm completion only after a successful final commit to storage. Recovery requires matching files, the original session and authorization | Kill the process during product analysis or writing. Inspect the pending record and original files. Automatic replay is prohibited. Failure to persist the final state must prevent a pass |
| Role boundaries | Permissions follow host sessions and observed writes match the actual files | Reject writes by reviewers, step requests by children, calls after permission release and incomplete check receipts |
| Diagnosis | Use the run ID and revision to reconstruct transitions, failure categories, timing and repairs | Earlier failures must remain visible after a successful repair. `checkFailures` counts only recorded nonzero exit codes. Make the check change the candidate and exit with `1`. Expect `DRIFT` and no increase in the count. A zero count cannot prove that no check ever failed. Routine queries must omit requests, file names, raw output and model text |

## Local verification order

Run from the Software Factory source root. Offline checks use Git, npm and Node.js 22.13 or later. They require no model service, external database or user DSH configuration.

```sh
npm run check
npm run test:coverage
```

`npm run check` verifies package contents and modules, bilingual manuals and architecture diagrams, source syntax and offline tests in that order. `npm run test:coverage` also reports line, branch and function coverage. Use uncovered branches to choose the next fault case. Neither test counts nor coverage prove that business requirements are met.

| Area | Repository tests | Dependencies and test doubles |
| --- | --- | --- |
| Rules, clarification, repair and review | `test/run.test.mjs`, `test/gates.test.mjs` | Deterministic role results and check receipts drive the actual run service, Git and SQLite |
| Design and scheduling | `test/delivery.test.mjs` | Exercises confirmation, design returns, dependency conflicts, parallel isolation, per-round checks and cumulative acceptance |
| Check selection, file boundaries and diff pagination | `test/check-entry.test.mjs`, `test/workspace.test.mjs` | Temporary Git projects cover command precedence, empty scripts, tracked and new files, executable bits, links, filters, raw bytes and Unicode |
| Exclusion, failures and recovery | `test/store.test.mjs`, `test/recovery.test.mjs` | Separate processes, real SQLite files and controlled faults. Terminate test children with `SIGKILL` to simulate interrupted writes |
| Tool and sandbox enforcement | `test/dsh.test.mjs` | Host doubles control permissions, cancellation, teardown, pagination and receipt ordering, including multiple calls in a single response |
| Role models | `test/models.test.mjs` | Isolated settings cover precedence, stale Web saves, cancellation and catalog errors |
| Installation and operations | `test/profile.test.mjs`, `test/cli-root.test.mjs`, `test/observability.test.mjs` | Temporary profiles and command doubles cover conflicts. The actual CLI checks directory identity, metrics, limited output and restoration from a quiescent copy |
| Manuals and maintenance records | `test/docs.test.mjs`, `test/doc-upstream.test.mjs` | Temporary pages and Git history exercise broken links, translation structure, note status, historical baselines and frozen archives |

## Exercise the real host

Prepare DSH and pnpm as described in the [installation prerequisites](../README.en.md#start). The current host validation baseline is macOS, Node.js 24.22.3, DSH 0.3.0-rc.3 and pnpm 12.23.0. Run from the Factory source root.

```sh
npm run test:dsh
```

`test/dsh.integration.mjs` packs, installs offline and links the plugin in a separate temporary directory. It checks conflicts, repeated installation and removal. It starts a real DSH Web instance listening on loopback only. `test/host-probe.mjs` substitutes a scripted model for the external model service. Preset composition, native children, file tools, sandbox and project checks use the actual host implementations. The test makes no requests to a real model. The adapters verify model choices, changes between batches, repeated fallback notices and usage counts against dispatch records.

The exercise uses DSH’s `never` approval policy in the temporary session. When the model requests closure, it must receive `AUTH_REQUIRED`. A subsequent query must confirm that the original session still owns the run and that its ID, revision and stage are unchanged.

The first exercise confirms requirements through native DSH questions and validates and independently reviews a design. Two builders change addition and its negative test separately. Both must start before either can proceed. The first check must fail. After repair, check and review again. Verify reviewers cannot write or submit prematurely, the commit and index remain unchanged, and `ready` and `matches` are correct. The run ID remains available after uninstall.

A second exercise has the build child write files and then submit an oversized summary. DSH must reject the summary and the following write attempt before ending the child session. The same child resubmits only its summary, with exactly one successful write per file. Factory records a single candidate, the check passes and a separate child reviews it. The run reaches `ready` with `matches=true`.

The second exercise also sends scripted answers through DSH’s actual question service. Skipping the first question ends the turn and keeps the question pending. It appears again only after a request to continue. Factory binds the valid answer to the specification field by question ID and reuses the draft and project source when replanning. The same exercise attempts a production edit first and requires Factory to deny it. One test write and one production edit then succeed in that order.

Another exercise has the independent reviewer request changes, then reaches `blocked` when repair produces no edits. The passing and blocked exercises check the acceptance summary that DSH receives. The stage result and subsequent status query must both show the same run ID, stage, check command and exit code, and independent review verdict.

GitHub CI selects checks based on the changed files. Changes limited to the README, manuals, diagram sources and images, or decision notes use the Ubuntu Node.js 24 job to validate bilingual docs, links, diagram sources and package contents. The remaining matrix jobs report the reason for omitting runtime checks on Ubuntu. For other changes or when the scope cannot be determined, `Check and pack` runs Node.js 22 and 24 on Ubuntu and macOS, checking the installed manual and CLI. The macOS Node.js 24 job also exercises the real host. `lint` reports separately. Installation of the real host requires npm access. The exercise uses isolated local data.

## Manual checks before release and remaining gaps

Choose a trusted project that you can restore. Exercise the boundary case in the [user guide](guide/README.en.md) in DSH Web with a real tool-capable model. Keep original code and user data local.

1. Prepare a request requiring clarification and a known boundary defect. Write down the expected outcome first. Check that the model asks for missing information, incorporates the answer into the specification and waits for the user to explicitly confirm it before designing tasks and regression tests.
2. **Interrupt before the first write.** In a separate run, interrupt a stage after it starts but before it writes any files. Follow the [recovery procedure](guide/README.en.md#recovery) to confirm that no processes remain and the worktree still matches the start of the stage. Request a resume in the original session and deny authorization. Expect `AUTH_REQUIRED` and an unchanged revision. Request a resume again, grant fresh one-time authorization and confirm the stage is ready to execute.
3. **Handle a partial write or a lost session.** Interrupt another run after a partial write. Check the preserved files and confirm that no processes remain. Request a resume in the original session. Expect `DRIFT` before any authorization prompt appears. If the original session is lost, skip the resume request. In either case, request closure in a Factory main session in the same worktree. Grant one-time authorization and verify that the run is `closed` and the files remain in place.
4. Verify the successful run’s final diff against each criterion and look for weakened tests. Record anonymized outcomes, durations and error categories. Keep raw conversations, paths and authorization content out of the report.

The scripted model cannot measure real-model comprehension, persistence or defect detection. Evaluate a real model, the manual approval UI, sandbox availability across operating systems, long-term disk growth and actual power-loss recovery in the deployment environment. There are no service-level commitments for these measures yet.
