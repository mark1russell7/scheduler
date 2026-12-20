---
"@mark1russell7/scheduler": patch
---

A job id that is a key of `Object.prototype`, for example `constructor`, gets the same plan as other ids. Before, `forwardRun` and `planPicks` took a function or an object as a planned end, and `forwardProblems` skipped a check.
