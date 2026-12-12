/** The registry of the policies of the package. */
import { MULTIQUEUE_POLICY } from "./multiqueue/policy.ts";
import { policyRegistry, type PolicyRegistry } from "./policy.ts";
import { SINGLE_QUEUE_POLICIES } from "./single-queue/policy.ts";

/**
 * The policies of the package, by their kinds. The first policy is `multiqueue`. The single-queue policies come next:
 * `fifo`, `strict-priority`, `shortest-job`, `shortest-remaining` and `earliest-deadline`.
 * A host with its own policy makes a registry with `policyRegistry` and gives it to `tick` and `replay`.
 */
export const POLICIES: PolicyRegistry = policyRegistry([MULTIQUEUE_POLICY, ...SINGLE_QUEUE_POLICIES]);
