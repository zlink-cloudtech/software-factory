# Prepare your first ticket in DSH Web

<a href="dsh-guide.md">简体中文</a> · <a href="dsh-guide.en.md">English</a>

Where does a single day start and end? Ask the product planner what store staff should see, the technical planner which orders might slip through, and the coordinator to turn their findings into one ticket.

## 1. Choose the factory preset

Start a new session in DSH Web. Open the mode menu above the composer at ① (Standard mode in the screenshot). Select ② **Software Factory · standard**, the coordinator preset with no role suffix.

![DSH Web with the mode menu at top left, the coordinator option on the right and the selected preset at bottom left](images/dsh-preset.png)

Once the same preset appears at ③, select an available model and enter your request. If the preset is missing, check [Web registration](operations.en.md#dsh-presets-and-skills), restart DSH Web and start a fresh session. A plugin installed only for `headless` will not appear here.

## 2. Give each planner a question

Send this in the chat. The subtasks share your workspace, so keep this step read-only.

> Store staff need to filter orders by order date. Selecting one day should show all orders for that day. Delegate the steps and expected results to spec and the edge cases to tech. Summarize their findings and list decisions I need to make. Analyze only and leave files untouched.

Check how the two plans fit together.

| Role | What to check |
|---|---|
| `spec` | Selecting day 2 for both dates shows the full day. Clearing the dates preserves the order status filter |
| `tech` | An order at 23:59 on day 2 qualifies. An order at midnight on day 3 does not. Which time zone defines those times? |

If you get only a generic summary, open separate sessions with **Software Factory · standard · spec** and **Software Factory · standard · tech**. Give both the same request and bring their findings back to the coordinator.

## 3. Finalize and submit the ticket

Return to the coordinator with your decision.

> Use the store’s time zone and include both dates. Change only the order list and leave exports alone. Draft one Issue with a separate title and three body lines starting with “Goal:”, “Scope:” and “Acceptance:”. Include the midnight boundary in the acceptance criteria.

**The DSH Team board tracks work inside the session.** Even after both planners finish, you still need to submit the ticket through your project’s intake process.

- **Projects that schedule work from Issues.** Check for duplicates, then create an Issue in the project’s GitHub or GitLab repository. Enter the agreed title and body. Ask an operator to add `factory:ready` after the last edit. Save the Issue number to follow `factory:in-progress` and the linked PR or MR. If no team picks it up, ask a maintainer to [check scheduling](pipelines.en.md#ready).
- **Default single-queue projects.** Give the draft to the operator to [register the ticket](operations.en.md#single-queue). Check the ID they return on the [console](../README.en.md#board). There is no need to create an Issue yourself.
