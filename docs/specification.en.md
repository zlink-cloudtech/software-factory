# Specification ticket operations reference

<a href="specification.md">简体中文</a> · <a href="specification.en.md">English</a>

The specification workflow turns a request into a verifiable, acceptable ticket; see the [runbook](operations.en.md#build-and-install) for entry points and [documentation types, ownership and references](documentation.en.md) for documentation rules.

## Commands and configuration

| Command or config | Purpose |
|---|---|
| `factory add ID "Title" "Details" --type feat\|bug\|doc\|refactor` | Register a ticket and request type; `--type` is independent of `--kind`; software tickets default to `feat`, and other deliveries such as `skill`/`mcp`/`readme` default to `doc` |
| `factory spec template feat` | Show the `feat` specification template; `bug`, `doc`, and `refactor` have matching templates |
| `maxSpecRepairs` | Specification repair round limit in `.factory/config.json`; default `2`, allowed `0` to `8` |
| `factory spec show ID` | Show specification state, questions, and `questionId` |

`issues.provider` in `.factory/config.json` defaults to `gh` (supports github.com only); `glab` supports gitlab.com only; `none` only disables Issue sync while specification and development still run locally. Upgraded old local projects must explicitly set `none` to run offline.

## Specification workflow

`factory run` waits for dependencies and runs in a native worktree. Planner maps each task to its acceptance criteria (AC). The template depends on the request type. `feat` covers target users, motivation, scenarios, priority, constraints, assumptions, metrics, UX journey and recovery, and when `ui.applicable=true` interaction, loading, empty, error, success, and responsive/accessibility states; when there is no UI it must state `ui.reason`. `bug` describes actual versus expected behavior; `doc` states audience and deliverable; `refactor` gives invariants and regression scope.

The engine tracks explicit open questions by field. The corresponding field must change after an answer and the Fixer cannot overwrite it. The machine can verify a change but cannot establish semantic agreement. Compare the answers and specification in `factory spec show ID`.

### Workflow

1. Planner drafts the specification once in `spec`, focusing on the user goal and its rationale.
2. Planner's `clarify` stage asks one question per round, at most 5 questions total; when input is needed the state is `needs-clarification` and the slot is released. The operator runs `factory spec show ID` to check the question and `questionId`, then runs `factory spec answer ID <questionId> "Answer"` to submit the answer and re-enqueue; the saved draft and Q&A are kept, no automatic guessing, and `--watch` resumes.
3. When the structure is non-compliant, the independent Fixer role `spec-fix` corrects the specification and triggers re-checking; each attempt gets at most `maxSpecRepairs` repair rounds (default 2, allowed 0 to 8).
4. After the structure is compliant, the Inspector role `spec-check` provides verifiable source excerpts and findings for each AC; invalid evidence puts the ticket on `held`. An operator runs `factory retry ID` to collect new evidence. The Fixer cannot supply it for the Inspector. Subjective suggestions are recorded for reference only.
5. The final machine gate `spec-gate` verifies structure, coverage, evidence, and question records; only after passing is an Issue created and build entered. Model verdicts do not authorize, and the four specification phases and gate never sign in to external issue trackers, never answer on the operator's behalf, and add no extra manual gate.
6. The four specification stages are `spec` (draft), `clarify` (clarification), `spec-fix` (fix), and `spec-check` (check), all read-only; any specification failure or non-compliant evidence blocks development.

After specification checks pass, the engine automatically creates one Issue per ticket before the first build. Before publishing, the engine verifies `origin` and local tool authorization; the published specification fields are `goal`, `scope`, `nonGoals`, `tasks`, and `acceptance` alongside the ticket ID, type and digest. Remove sensitive content before drafting. The engine rejects suspected credentials and private paths. `gh` supports github.com only, `glab` supports gitlab.com only, and `none` only disables Issue sync; an Issue publish failure blocks development, keeps evidence, and can be retried with `factory retry ID`.

### Delivery and retries

Use `"issues":{"provider":"none"}` to disable issue creation or `"issues":{"provider":"glab"}` to choose GitLab. Check both `.factory/config.json` and `.factory/local.json`. The local setting overrides the project setting. The engine never publishes the original conversation or the review transcript.

Keep the same ID for retries. A local receipt and a remote marker prevent routine duplicate submissions. If creation timed out, check the target repository before retrying. If no matching issue appears, only an operator who has ruled out remote creation should move the pending receipt at `.factory/state/issues/<ID>.json` aside. Use a new ticket for a different specification. Separate clones have no shared lock.

## Example and read-only checks

For the e-commerce `feat` scenario "batch-update cart quantities and estimate shipping instantly": users want to adjust multiple SKUs at once and see live shipping; AC covers weak-network loading, retryable network failure, empty-cart hint, successful submission, and narrow-screen usability; on failure old quantities remain and an error is shown.

These read-only commands inspect the current specification and configuration without changing tickets:

```sh
factory spec show T-1
node -e "const fs=require('fs');const p='.factory/config.json';const local='.factory/local.json';const cfg=fs.existsSync(local)?{...JSON.parse(fs.readFileSync(p,'utf8')),...JSON.parse(fs.readFileSync(local,'utf8'))}:JSON.parse(fs.readFileSync(p,'utf8'));console.log(cfg.issues)"
```

Counterexamples: putting implementation design (HOW) into a specification, creating an issue online without checking published content, or omitting `ui.reason` for a `ui.applicable=false` backend-only ticket.
