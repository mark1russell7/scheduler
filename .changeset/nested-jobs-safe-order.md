---
"@mark1russell7/scheduler": patch
---

Nested jobs and no deadlock. A job can run inside a running job (`parent`), and it takes the unused needs of its parent first. A job can state its `claim`. Each start keeps a safe order of the running trees (the rule of the banker). The optional `reservation` rule holds the room of a large job inside a safe order. The new query `explain` gives the reason of each wait, the graph of the waits, its cycles and the stuck jobs.
