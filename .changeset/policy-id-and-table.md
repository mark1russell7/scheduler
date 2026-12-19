---
"@procedures/scheduler": patch
---

The policy id on the signals, and the replay table as a procedure.

- The span, the log record and the two metrics of each call with a policy have the new attribute `scheduler.policy`. Its value is the kind of the policy, or `_OTHER` for a kind that the package does not know. The metrics thus give the rate, the errors and the duration of each policy.
- `scheduler.table` gives the value of `policyTable`: one forward run for each policy of a list, on the same jobs. Its span and its log record have the list of the policy ids. Its metric points have no policy id.
- `POLICY_ATTRIBUTE`, `OTHER_POLICY`, `policyId`, `schedulerTable` and the type `TableInput` are new exports.

Before 1.0.0, a new feature raises PATCH, so this change is a PATCH change.
