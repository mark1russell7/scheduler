---
"@procedures/scheduler": patch
---

The procedure `scheduler.scenarioPolicy` reads the policy block of a scenario with `parseScenarioPolicy`. It gives the policy with each param, the id and the problems of the block. A bad block is not an error: the call gives its problems. The call has a span, metrics and a log record with the count of the problems.
