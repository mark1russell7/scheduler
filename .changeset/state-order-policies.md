---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The other policies of a forward plan. The policies `priority-order`, `score-order` and `due-order` keep the order of the state in a tie. `Job.score` is a new optional field, and `score-order` reads it. `QueueTree.last` names the queue of a last tier: its jobs start only when no other queue gives a pick. `withLastTier` gives this tier to a policy of a host. A queue can have the flag `first`. A pick of the multiqueue has the field `tier`: `urgent`, `overdue` or `share`. A level of a pick has it only for `urgent` and `overdue`, so the stored histories do not change. `scenarioRun` gives the policy of the engine and the tree of queues for the policy of a scenario. `@procedures/scheduler` adds `scheduler.scenarioRun`.
