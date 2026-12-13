---
"@mark1russell7/scheduler": patch
---

Hybrid policies as terms of the combinators of `@mark1russell7/strategy-space`. A term is JSON data: a config of the policy space, or a combinator with its arguments. `resolveTerm(term, registry)` gives the policy of a term, and `hybridPolicy(kind, term, registry)` gives a definition with its own kind for a registry.

- `sequence`: the first argument chooses a queue with its pick, and the second argument picks from the jobs of that queue.
- `fallback`: the second argument picks when the first gives no job.
- `portfolio`: each argument proposes one job, and the pick rule `vote`, `oldest`, `priority` or `deadline` chooses one.
- `dispatch`: a measure of the view (`ready`, `blocked`, `running`, `oldest-wait` or `utilization`) chooses the argument by its limits.

`termProblems(term, registry)` gives the problems of a value, with the place of each problem. `policyTerm`, `termText`, `viewMeasure`, `POLICY_COMBINATORS`, `PORTFOLIO_PICKS`, `DISPATCH_MEASURES` and `MAX_TERM_DEPTH` are new exports too.
