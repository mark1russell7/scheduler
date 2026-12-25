---
"@mark1russell7/scheduler": patch
---

The simulator and a tick over a long queue are faster. This is a PATCH change because the package is before 1.0.0, no export changes, and the picks stay the same.

- An index holds the open jobs of a run. It changes only at a ship, a new job or a start, so a clock step does not read the dependencies of each waiting job.
- A tick calculates the facts of a start one time for the jobs with the same needs and the same claim.
- One pick of the multiqueue looks at each entry one time and does no sort.
- A plan of 1688 jobs with 100 runs takes about 9 seconds of processor time with the policy `multiqueue`. It took more than 2 minutes before.
- A dependency of a simulation now opens only at the ship of its own job. Before, a job whose id had the form `ship <id>` opened the jobs that depend on `<id>`.
