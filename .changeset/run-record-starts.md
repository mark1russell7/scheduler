---
"@mark1russell7/scheduler": patch
---

The run record of `simulate` has the new field `starts`: the day at which a worker took each job. A reader gets the wait of a job or of a queue from it. The option `keepRuns` gives the record.
