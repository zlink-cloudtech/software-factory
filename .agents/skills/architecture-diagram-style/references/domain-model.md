# UML Domain Model

- Objects use ownership colours; ordinary relation lines are neutral.
- Each object shows its name and only the key attributes; full fields go in L2 or a text table.
- Use UML association, multiplicity (`1`, `0..*`, `1..*`), dependency, aggregation, or composition according to the real semantics. Use composition only when lifecycle dependency is confirmed. Put multiplicity at the relevant association end.
- Map domain objects to implementation resources with a dashed dependency labelled `«maps to»` or a similar relation stereotype.
- Only data the system holds; no deployment units, processes, or clusters.

Example:

```
Order 1 ◆—— 1..* OrderLine        (composition: lines die with the order)
Order 1 ——— 0..* Payment
Payment - - «maps to» - -> payments table
```
