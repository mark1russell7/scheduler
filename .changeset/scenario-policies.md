---
"@mark1russell7/scheduler": patch
---

The policies of a scenario as a strategy space. `SCENARIO_POLICY_SPACE` has one option for each policy of a scenario (`multiqueue`, `priority`, `cost-of-delay`, `due-date`, `fair-share` and `worth-per-token`), with the range and the default of each param. The new function `parseScenarioPolicy` reads the policy block of a scenario document, and the config check of the space decides if the block is good. `scenarioPolicyOf` turns a config of a search back into a policy block. `scenarioPolicyConfig` gives the config of a block, and `isScenarioPolicyId` tells the id of a policy.
