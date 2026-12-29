# Prepare your first ticket in Codex

<a href="codex-guide.md">简体中文</a> · <a href="codex-guide.en.md">English</a>

Start in a project chat. Ask the coordinator to turn a short request into a ticket with testable outcomes. The coordinator has read-only access. Once you agree on the draft, submit it through your project’s intake process.

## 1. Find the project coordinator

Open the target project in Codex and go to **Plugins**. Search for `factory-standard` at ①, open the matching plugin at ② and make sure it is enabled. Return to the project chat and look for the `standard-coordinator` skill.

![Codex Plugins with the search field at ① and the factory-standard result at ②](images/codex-plugin.png)

If you get no results, check [project setup](../README.en.md#getting-started) and [marketplace registration](operations.en.md#enabling-natively-on-the-platform).

Send this in a new chat. Substitute a small change from your own project if you prefer.

> Use standard-coordinator to draft one ticket. Store staff want to filter orders by order date. Selecting one day should show all orders placed that day. Ask me about decisions that affect acceptance, then give me a title, goal, scope and acceptance criteria. Draft only.

## 2. Check the draft against a boundary case

A clerk travelling abroad might see a different date on their phone from the date at the store. If the coordinator asks which time zone defines a day, reply in the same chat. You can also volunteer the detail.

> Use the store’s time zone and include both dates. Clearing the date range should keep other filters. Only change the list. Keep exports as they are.

Review the draft. Use a title such as “Filter orders by store date” and these three lines as the body.

- Goal: Let store staff find orders by order date.
- Scope: Add a date range to the order list using the store’s time zone. Leave exports unchanged.
- Acceptance: Selecting days 1–2 includes both days and excludes day 3. Selecting day 2 alone returns all orders for that day. Clearing the dates keeps other filters.

## 3. Submit once and save the number

**Projects that schedule work from Issues.** Search the target GitHub or GitLab repository for an existing Issue. If none exists, create one with the title and body in their respective fields. Save the number and ask an authorized operator to add `factory:ready` after the final edit. Once the scheduler picks it up, look for `factory:in-progress` on the Issue and later a linked PR or MR. If nothing changes, give the number to the maintainer to [check authorization and scheduling](pipelines.en.md#ready).

**Projects using the default single queue.** Give the agreed draft to the operator to [register in the project queue](operations.en.md#single-queue). Use the ticket ID they return to track it on the [console](../README.en.md#board). The factory may publish an Issue automatically, so avoid creating a duplicate.
