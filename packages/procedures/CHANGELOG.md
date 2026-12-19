# @procedures/scheduler

## 0.1.0

### Minor Changes

- 8ec1071: The first version. The scheduler engine as procedures of `@procedures/client`: `scheduler.tick`, `scheduler.replay`, `scheduler.explain` and `scheduler.forward`. Each procedure gives the value of the plain function of `@mark1russell7/scheduler`. A value that the engine refuses gives an `InvocationError` with the code `VALIDATION_ERROR`. Each call has a span, a count, a duration and a log record.

### Patch Changes

- 8ec1071: The records of the picks as procedures. `scheduler.picks` gives the value of `recordTick`, `scheduler.plan` gives the value of `planPicks`, and `scheduler.compare` gives the value of `comparePlans`. Each call has a span, a count, a duration and a log record.
- 0d36742: The state of a plan at a time as a procedure. `scheduler.state` gives the value of `stateAt`. Each call has a span, a count, a duration and a log record.
- Updated dependencies [c23a1f6]
- Updated dependencies [337c53c]
- Updated dependencies [befdbce]
- Updated dependencies [17a3214]
- Updated dependencies [8ec1071]
- Updated dependencies [fdb8aa3]
- Updated dependencies [031fa82]
- Updated dependencies [9f5a470]
- Updated dependencies [7552a43]
- Updated dependencies [0d36742]
  - @mark1russell7/scheduler@0.2.0
