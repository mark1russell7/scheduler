---
"@mark1russell7/scheduler": patch
---

The record of a simulation holds its result, and a replay checks it. The field `record` of `simulate` now has the bands of the curve (`curve`), the value volume (`volume`) and the worth of each job (`worth`), next to the content hash of the input, the policy and the seeds. It is plain JSON data.

- `replaySimulation(record, input)` is new in the entry `@mark1russell7/scheduler/simulate`. It runs the input again and checks that the new record is the same. A record that went through JSON text gives the same answer.
- When the input does not have the hash of the record, no run is done and `problems` tells it. When a field differs, `problems` names the field.

Before 1.0.0, a new feature raises PATCH.
