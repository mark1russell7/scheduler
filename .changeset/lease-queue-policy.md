---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The policy `lease-queue` gives the grants of a lease broker: a nested job first, then an urgent tier, then the priority with aging in steps. The first job of the queue gets a hold, and a later job starts only when it cannot delay that job. `leaseHoldOf` gives the hold of a view. The replay of 42 recorded logs of a broker gives the same grants.
