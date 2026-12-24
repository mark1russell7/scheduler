---
"@procedures/scheduler": patch
---

The procedure `scheduler.worth` gives the worth of each item over a graph of impacts, and the paths and the incoming edges of one item. It refuses a graph with a problem. Each call has a span, a count, a duration and a log record. This is a PATCH change because the package is before 1.0.0 and the procedure is new.
