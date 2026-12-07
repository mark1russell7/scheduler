---
"@mark1russell7/scheduler": minor
---

The first version of `@mark1russell7/scheduler`: one scheduler engine as data. A state has resources with a capacity, a tree of queues with shares, and jobs with needs and dependencies. A policy is data. One pure tick gives the picks, and a replay gives a pick history again. The first policy is the multiqueue, and the entry `./multiqueue` has its flat form.
