---
"@mark1russell7/scheduler": patch
---

The records of the picks. The new function `recordTick` gives the picks and the state of `tick`, and a record of each pick: the rule that chose the job and the jobs that the pick passed, each with its reasons. The new function `planPicks` gives the plan of a forward run as pick records, with a default horizon of one hour. The new function `comparePlans` gives the change of each job between two plans.
