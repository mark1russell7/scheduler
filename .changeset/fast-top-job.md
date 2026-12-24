---
"@mark1russell7/scheduler": patch
---

A tick over a long queue does less work. The engine made a map of the running jobs for each waiting job at each pick. Now it makes this map only for a job with a parent. Each policy gives the same picks as before.

PATCH: an internal change with no effect on the public API.
