---
"@mark1russell7/scheduler": patch
---

The replay table of the policies. `policyTable(input, policies, registry)` runs each policy on one input with `forwardRun`. Each row has the count of the jobs that start, a summary of the waits, the span of the run and the use of each resource. The package has the new dependency `@mark1russell7/rigor-statistics`.
