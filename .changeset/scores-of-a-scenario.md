---
"@mark1russell7/scheduler": patch
---

The scores of a scenario have exact definitions. This is a PATCH change because the package is before 1.0.0 and each export is new. No policy id and no result changes.

- The policies `cost-of-delay` and `worth-per-token` name a goal, and the caller sets the score. Two callers can thus use one name for two formulas.
- `SCENARIO_SCORES` gives one id, one formula and the facts of each score: `value-per-size`, `priority-reach-per-size`, `worth-per-size` and `worth-per-used-token`. `scenarioScore` calculates one score.
- `valuePerSizeScores` of the entry `/simulate` is a second name of `costOfDelayScores`.
