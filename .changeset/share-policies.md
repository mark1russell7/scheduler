---
"@mark1russell7/scheduler": patch
---

The share policies and backfill. The registry `POLICIES` has five more policies: `fair-share` (with decayed usage and the param `halfLifeMs`), `stride` (with the param `windowMs`), `lottery` (seeded draws by share) and `drf` (dominant resource fairness). Each one reads the tree of queues and the shares, and keeps no state between ticks. `backfill` is EASY backfill: the first job that cannot start gets a reservation at its shadow time, and a later job starts only when its estimate ends before that time or fits in the extra room.

The view of a policy has two new optional fields: `blocked`, the jobs that cannot start, and `needed`, the jobs that a running job waits for. A view without them stays good.
