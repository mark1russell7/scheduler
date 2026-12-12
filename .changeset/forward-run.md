---
"@mark1russell7/scheduler": patch
---

The forward run. The new function `forwardRun` runs a policy forward on a clock from a start to a horizon. Worker lanes are the units of a resource, and a lane keeps the affinity key of its last job warm. The jobs that run at the start end at their planned ends. The duration of a job is the median of its size, or one seeded draw from its law. Each job that does not start has a reason. The new function `forwardProblems` gives the problems of an input.
