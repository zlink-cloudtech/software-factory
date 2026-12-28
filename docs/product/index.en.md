# Example requirement for releasing a dependent ticket

<a href="index.md">简体中文</a> · <a href="index.en.md">English</a>

This example illustrates the entry page of a product knowledge base. Replace the scenario, goals, and acceptance criteria with your product’s requirements. For operational steps, see the [runbook](../operations.en.md).

## User goals

A developer submits two tickets. The first fixes a date filter that excludes the end date. The second updates the user guide. The writer wants to document the behavior that actually shipped. Meanwhile, a colleague can keep working on an unrelated sign-in fix.

An operator needs to answer two questions. Why hasn’t work on the guide started? If the fix is blocked, which record explains what to do next?

## Acceptance boundaries

These scenarios assume a single queue with explicit dependencies and delivery through GitHub pull requests.

| Observable situation | Expected outcome |
|---|---|
| The fix is in progress and capacity is available | Work on sign-in can start. The guide waits |
| The fix passed local tests and independent review. The pull request is open | The candidate commit and check results are available. The guide waits |
| The remote merge has yet to be verified locally | The operator can identify the request awaiting synchronization. The guide waits |
| The factory verifies the merge on the local base and marks the fix `merged` | The guide becomes eligible and starts when capacity is available |
| The fix is rejected or the request closes without a merge | Records remain available. The guide waits while the operator revisits the dependency |

## Who can authorize delivery

- The project expresses mandatory conditions as repeatable checks. For example, selecting a single day must return that day’s orders. Require human confirmation wherever judgment is needed.
- Implementation, repair, and independent review are separate. Reviewers report concerns and the engine enforces checks and merge rules. Operators can inspect the evidence and decide whether to approve, reject, or retry after investigation.
- The factory does not host code, models, or credentials. Projects must explicitly enable automatic merging of low-risk requests. Tickets cannot reorder stages or relax protected paths.

For documentation and skills, see [acceptance criteria by deliverable](../evolution.en.md#productivity-branches-and-document-delivery). For module responsibilities, see the [architecture guide](../architecture.en.md).
