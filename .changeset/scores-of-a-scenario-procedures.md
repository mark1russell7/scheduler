---
"@procedures/scheduler": patch
---

The procedure `scheduler.scenarioScores` gives one score of a scenario for each job, by the exact formula of `SCENARIO_SCORES`. It refuses a job without a fact of the formula. This is a PATCH change because the package is before 1.0.0 and the procedure is new.
