# Specification ticket operations reference

> With `pipelines` enabled, `factory run` stops after Issue publication. Follow [the three pipelines](pipelines.en.md) for manual readiness, development and delivery. The single-queue flow below applies to projects without this setting.

<a href="specification.md">简体中文</a> · <a href="specification.en.md">English</a>

The specification workflow turns a request into a verifiable, acceptable ticket; see the [runbook](operations.en.md#build-and-install) for entry points and [documentation types, ownership and references](documentation.en.md) for documentation rules.

## Commands and configuration

| Command or config | Purpose |
|---|---|
| `factory add ID "Title" "Details" --type feat\|bug\|doc\|refactor [--entry product\|technical]` | Register a ticket, request type and entry; `--type` is independent of `--kind`; software tickets default to `feat`, and other deliveries such as `skill`/`mcp`/`readme` default to `doc` |
| `factory spec template feat` | Show the `feat` specification template; `bug`, `doc`, and `refactor` have matching templates |
| `maxSpecRepairs` | Specification repair round limit in `.factory/config.json`; default `2`, allowed `0` to `8` |
| `factory spec show ID` | Show specification state, the `pending` first question, the `remaining` questions, and `questionId` |

`issues.provider` in `.factory/config.json` defaults to `gh` (supports github.com only); `glab` supports gitlab.com only; `none` only disables Issue sync while specification and development still run locally. Upgraded old local projects must explicitly set `none` to run offline.

## Specification workflow

The team adds an independent technical role `tech` (Tech Planner) to the existing six roles; the product role `spec` is compatible with the original Planner name, giving a seven-role team, and all requirement roles are read-only. The entry is selected with `--entry product|technical`: `feat` and `doc` default to `product`, while `bug` and `refactor` default to `technical`; `feat` must start with the product entry. The product entry starts from user pain points, value, experience, and product knowledge; technical debt may use the technical entry directly.

Only handoff results, permissions, and gates are constrained, not reasoning methods. `factory run` waits for dependencies and runs in a native worktree. The entry role (product role `spec` or technical role `tech`) drafts once and continues clarification, writing **WHAT / WHY** rather than **HOW**; by type: `feat` covers target users, motivation, scenarios, priority, constraints, assumptions, metrics, UX journey and recovery, and when `ui.applicable=true` interaction, loading, empty, error, success, and responsive/accessibility states, with no UI requiring `ui.reason`; `bug` describes actual versus expected behavior; `doc` states audience and deliverable; `refactor` gives invariants and regression scope. After clarification, the independent `tech` phase returns only tasks mapped to acceptance criteria and does not rewrite upstream goals and acceptance criteria.

The engine tracks explicit open questions by field. The corresponding field must change after an answer and the Fixer cannot overwrite it. The machine can verify a change but cannot establish semantic agreement. Compare the answers and specification in `factory spec show ID`.

### Workflow

1. The entry role's `spec` phase drafts the specification once, writing **WHAT / WHY** rather than **HOW**.
2. The entry role's `clarify` phase raises at most 5 questions per round, and need not ask the full count; when answers are needed the state is `needs-clarification` and the slot is released. The operator runs `factory spec show ID` to view the `pending` first question and the `remaining` questions, then answers in order with `factory spec answer ID <questionId> "Answer"`; after all are answered the ticket is automatically re-enqueued and rescanned until there are no new questions, with no cap on total questions or rounds. The saved draft and Q&A are kept, no automatic guessing, and `--watch` resumes.
3. The independent `tech` phase returns only the task-to-acceptance mapping and does not rewrite upstream goals and acceptance criteria.
4. When the structure is non-compliant, the independent Fixer role `spec-fix` corrects the specification and triggers re-checking; each attempt gets at most `maxSpecRepairs` repair rounds (default 2, allowed 0 to 8).
5. After the structure is compliant, the Inspector role `spec-check` provides verifiable source excerpts and findings for each AC; invalid evidence puts the ticket on `held`. An operator runs `factory retry ID` to collect new evidence. The Fixer cannot supply it for the Inspector. Subjective suggestions are recorded for reference only.
6. The final machine gate `spec-gate` verifies structure, coverage, evidence, and question records; only after passing is an Issue created and build entered. Model verdicts do not authorize. Requirement roles and the gate never sign in to external issue trackers, never answer on the operator's behalf, and add no extra manual gate; project knowledge and verified results remain in project docs, and no role may rewrite its own rules automatically.
7. Existing gate checks and the issue-creation flow are unchanged; any specification failure or non-compliant evidence blocks development.

After specification checks pass, the engine automatically creates one Issue per ticket before the first build. Before publishing, the engine verifies `origin` and local tool authorization; the published specification fields are `goal`, `scope`, `nonGoals`, `tasks`, and `acceptance` alongside the ticket ID, type and digest. Remove sensitive content before drafting. The engine rejects suspected credentials and private paths. Inline scoped npm package names and predefined temporary directory placeholders such as `/tmp/<missing-dir>` are valid examples. Keep actual paths private. `gh` supports github.com only, `glab` supports gitlab.com only, and `none` only disables Issue sync; an Issue publish failure blocks development, keeps evidence, and can be retried with `factory retry ID`.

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
