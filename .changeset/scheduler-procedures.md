---
"@procedures/scheduler": minor
---

The first version. The scheduler engine as procedures of `@procedures/client`: `scheduler.tick`, `scheduler.replay`, `scheduler.explain` and `scheduler.forward`. Each procedure gives the value of the plain function of `@mark1russell7/scheduler`. A value that the engine refuses gives an `InvocationError` with the code `VALIDATION_ERROR`. Each call has a span, a count, a duration and a log record.
