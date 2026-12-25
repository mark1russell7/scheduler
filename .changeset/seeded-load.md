---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

A new entry `/load` makes a seeded stream of jobs that share a machine, and runs the policies of the engine on it. `loadJobs` gives the jobs, `runLoad` gives the record of each job, the samples and the score, and `compareLoads` gives the score of each policy on the same jobs. The procedures `scheduler.load` and `scheduler.loadCompare` give the same values. PATCH: new exports before 1.0.0, and no other change.
