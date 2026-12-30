# UML Sequence Diagram

- Participant heads use ownership colours; lifelines, messages, and fragment frames use a neutral colour (for example `#555555`).
- Lifelines run top to bottom in time order. Participant names match the system relationship diagram.
- Synchronous call: solid line, filled arrowhead. Asynchronous message: solid line, open arrowhead. Return: dashed line, open arrowhead. Draw resource change notifications, async logs, and similar by their real nature.
- Use `alt`, `opt`, `loop`, `break` fragments as needed. Guards as `[condition]`; separate mutually exclusive branches with a divider.
- Show the key moments of success, failure, and asynchronous effect.
- Message text is a short operation or business meaning. Add protocol, parameters, or implementation detail only when needed to understand the flow.
- One diagram per key flow.
