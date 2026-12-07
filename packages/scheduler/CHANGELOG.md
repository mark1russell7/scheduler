# @mark1russell7/scheduler

## 0.1.0

### Minor Changes

- 83cdb0b: The first version of `@mark1russell7/scheduler`: one scheduler engine as data. A state has resources with a capacity, a tree of queues with shares, and jobs with needs and dependencies. A policy is data. One pure tick gives the picks, and a replay gives a pick history again. The first policy is the multiqueue, and the entry `./multiqueue` has its flat form.
  
  The flat multiqueue differs from the fleet copy in two places. The names are `multiqueueTargets`, `MultiqueueCandidate` and `MultiqueuePick`. A queue id such as `constructor` now gets its target: the fleet copy gave it no number.
