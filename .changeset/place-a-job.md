---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The machine of a job in a pool of machines. The new function `placeJob(input)` keeps a job at its home when the home has the room. If not, it gives the machine where the job is ready first, with the time to copy its files. A job with a zone does not leave it. The procedure `scheduler.place` gives the same value, with a span, a count, a duration and a log record.
