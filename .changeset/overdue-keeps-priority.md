---
"@mark1russell7/scheduler": minor
---

The overdue rule of the multiqueue keeps the order of the priorities. This is a MINOR change because the package is before 1.0.0 and the pick order changes, which is a breaking change of behavior.

- In a queue, the order is the priority, then an overdue entry, then a warm affinity key, then the oldest entry. Before this change, an overdue entry went before each entry of a better priority.
- Across the queues, an overdue first entry gets the pick, also over the shares. Of the overdue first entries, the best priority goes first, then the oldest entry. Before this change, the oldest overdue first entry got the pick, also when an overdue first entry of a better priority waited.
- The overdue rule is one tier or a list of tiers. An entry is overdue when one tier holds it. A tier with `afterMs: 0` makes its priorities urgent. One rule object stays good.
- The multiqueue policy of the engine has two new params: `urgent`, with the default `false`, and `urgentMaxPriority`, with the default 0. With `urgent: true`, each job of a priority up to `urgentMaxPriority` is overdue at once. The policy then holds two tiers: the tier of `overdue` and the urgent tier. The defaults keep the picks of the old params.

Only the golden records of inputs with an overdue rule change. These are 28 of the 160 seeded inputs of the multiqueue and 11 of the 120 seeded inputs of the forward run. The recorded plan of the forward run also changes.
