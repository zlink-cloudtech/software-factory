# Submit your first ticket in an Orca group

<a href="orca-guide.md">简体中文</a> · <a href="orca-guide.en.md">English</a>

Use a factory group already bound to your project. The machine owner can submit requests, answer questions and check progress there. A maintainer must first [connect group intake and start the planning service](operations.en.md#submitting-and-tracking-requirements-in-a-group).

## 1. Send a request in the main group conversation

Open the project group. Check **Replies** at ① below the message field. If it already shows your team’s **Coordinator**, keep it. If it shows the Approver or another role, select the Coordinator from the menu. The team prefix may differ.

![Orca group composer with the Coordinator selected in the Replies menu at ① and the message field at ②](images/orca-reply.png)

As the machine owner, send the following plain text in the main group conversation at ②. Omit quote markers, screenshots and forwarded content. Avoid side threads.

> Submit a request: Add an order date filter to the order list. Include both dates. Include every order on the selected day. Keep other filters when clearing the dates.

## 2. Check the receipt

| What you receive | What to do |
|---|---|
| A ticket ID such as `ORCA-0123456789abcdef` and a queue state | Save the ID. The ticket is queued for the planning service |
| A summary and a code | Check the summary. To proceed, send “Confirm submission ABCD1234” as your next message within 24 hours, replacing the sample code with yours. Wait for an ID |
| Only a task breakdown or no receipt | Check which role replied and ask the maintainer to inspect the queue. Avoid resending until you know the ticket is missing |

## 3. Answer questions in the same group

Suppose the first question in round one asks which time zone defines a day. Replace the ID, round and question number with those in the notification and send a new message.

> ORCA-0123456789abcdef R1 Q1 Use the store’s time zone.

**On 0.8.1 and later**, you can also reply in plain language, for example “Use the store’s time zone.” Check that the preview matches the right question, then send `ok` as your very next message within 15 minutes. To file a separate request while questions are pending, start with “Submit a request” as in step 1.

If the round has expired, check progress and answer the latest question. Include the full ID when several tickets are active.

## 4. Check progress and find the Issue

Use your own ID in this message in the same group.

> Status ORCA-0123456789abcdef

At `queued`, the ticket is waiting for the planning service. Ask the maintainer to check the service if it stays there. At `planned`, use the number in the notification to find the Issue, check the acceptance criteria and ask an operator to [authorize development](pipelines.en.md#ready). You can also look up progress by Issue number, for example “Status #31”.
