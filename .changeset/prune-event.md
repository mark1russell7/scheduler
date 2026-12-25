---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The prune of the ended records keeps the size of a state. This is a PATCH change: before 1.0.0, a feature raises PATCH.

- `pruneEnded({ state, policy, now, keep })` removes the ended records that no later tick of the policy reads. The later picks stay the same.
- The new event `prune` is for the history of a service. `replay` and `scheduler.replay` take it.
- `policyHistoryMs` gives the time for which a policy reads an ended record. A policy of a host tells it with the optional `historyMs` of its `PolicyDefinition`.
- The new procedure `scheduler.prune` gives the same value, with the count of the records and of the removed records on its span and its log record.
