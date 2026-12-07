/** The registry of the policies of the package. */
import { MULTIQUEUE_POLICY } from "./multiqueue/policy.ts";
import { policyRegistry, type PolicyRegistry } from "./policy.ts";

/**
 * The policies of the package, by their kinds. The first policy is `multiqueue`.
 * A host with its own policy makes a registry with `policyRegistry` and gives it to `tick` and `replay`.
 */
export const POLICIES: PolicyRegistry = policyRegistry([MULTIQUEUE_POLICY]);
