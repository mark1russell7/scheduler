/**
 * The seeded inputs of the affinity rule of the flat multiqueue: 10,000 inputs with no rank, where candidates have an affinity.
 * The first implementation of the policy and this package gave other picks on such inputs, because this package did not read the field.
 * The data are synthetic.
 */
import { random } from "@mark1russell7/rigor-generators";
import type { MultiqueueCandidate, MultiqueueInput } from "../src/multiqueue/index.ts";

/** The seed of the inputs. A new seed needs a new hash in the test. */
export const AFFINITY_SEED = 20_261_224;

/** The count of the inputs. */
export const AFFINITY_CASES = 10_000;

// A fixed time, so that no input reads the clock.
const NOW = Date.parse("2099-01-05T12:00:00Z");
const HOUR = 3_600_000;
const QUEUES = ["a", "b", "c", "d"];
const REPOS = ["one", "two", "three"];

/** This function gives the input with the number `index`. No input has a rank. */
export function affinityCase(index: number): MultiqueueInput {
  const r = random(AFFINITY_SEED).fork(`case ${index}`);
  const ids = QUEUES.slice(0, r.int(1, 4));
  const candidates = Array.from({ length: r.int(2, 12) }, (_, i): MultiqueueCandidate => ({
    ref: `job/${i}`,
    queue: r.pick(ids),
    priority: r.int(0, 3),
    repo: r.chance(0.5) ? r.pick(REPOS) : null,
    since: NOW - r.int(0, 48) * HOUR,
    // Many candidates have no share, and some have the share 0. The two are equal for the rule.
    ...(r.chance(0.6) ? { affinity: r.pick([0, 0.25, 0.5, 0.75, 1]) } : {}),
  }));
  const counts = (): Record<string, number> => Object.fromEntries(ids.filter(() => r.chance(0.5)).map((id) => [id, r.int(0, 3)]));
  return {
    queues: ids.map((id) => ({ id, share: r.int(1, 4), ...(r.chance(0.15) ? { first: true } : {}) })),
    spill: r.chance(0.5) ? r.pick(ids) : null,
    candidates,
    claims: counts(),
    served: counts(),
    warm: REPOS.filter(() => r.chance(0.3)),
    now: NOW,
    agingMs: r.pick([0, 24 * HOUR]),
    ...(r.chance(0.5) ? { overdue: [{ afterMs: 0, maxPriority: 0 }, { afterMs: r.pick([12, 24, 36]) * HOUR, maxPriority: r.int(0, 3) }] } : {}),
  };
}
