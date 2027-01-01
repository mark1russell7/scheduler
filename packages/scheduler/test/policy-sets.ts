/**
 * The shared parts of the tests of the policies: the seeded set of states of the distinctness gates, and the arbitrary
 * of the hybrid terms. The data are synthetic.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import { enumerateSpace } from "@mark1russell7/strategy-space";
import * as fc from "fast-check";
import {
  DISPATCH_MEASURES,
  POLICIES,
  PORTFOLIO_PICKS,
  emptyState,
  policySpace,
  policyTerm,
  termProblems,
  type DispatchMeasure,
  type EndedJob,
  type Job,
  type PolicyRegistry,
  type PolicyTerm,
  type QueueTree,
  type SchedulerState,
} from "../src/index.ts";

/** The fixed time of the seeded set, so that no test reads the clock. */
export const SET_TIME: number = Date.parse("2099-01-05T12:00:00Z");

const HOUR = 3_600_000;

/** Two queues of the top level, with the shares 2 and 1. */
const TWO: QueueTree = { queues: [{ id: "a", share: 2 }, { id: "b", share: 1 }], spill: null };

/** The arbitrary of one job of the seeded set: a queue, a priority, a wait, a size, a deadline and an earlier run. */
const itemArb = fc.record({
  queue: fc.constantFrom("a", "b"),
  priority: fc.integer({ min: 0, max: 3 }),
  waitHours: fc.integer({ min: 0, max: 48 }),
  size: fc.oneof(fc.integer({ min: 1, max: 20 }), fc.constant({ family: "recorded" as const, values: [1, 2, 40] })),
  deadlineHours: fc.option(fc.integer({ min: 1, max: 48 }), { nil: undefined }),
  ranMs: fc.option(fc.integer({ min: 1, max: 15 }), { nil: undefined }),
  // Most jobs need one slot. A job that needs more slots can wait while a slot is free, so the backfill policy has a head.
  slots: fc.constantFrom(1, 1, 1, 2, 3),
});

/** The arbitrary of the states of the seeded set: two queues with shares, from 1 to 4 slots and from 1 to 6 jobs. A job needs 1 to 3 slots. */
export const setArb: fc.Arbitrary<SchedulerState> = fc.record({ slots: fc.integer({ min: 1, max: 4 }), items: fc.array(itemArb, { minLength: 1, maxLength: 6 }) }).map(({ slots, items }) => {
  const waiting = items.map((item, index): Job => ({
    id: `j${index}`,
    queue: item.queue,
    size: item.size,
    needs: { slot: Math.min(item.slots, slots) },
    deps: [],
    priority: item.priority,
    affinity: null,
    since: SET_TIME - item.waitHours * HOUR,
    ...(item.deadlineHours === undefined ? {} : { deadline: SET_TIME + item.deadlineHours * HOUR }),
  }));
  const ended = items.flatMap((item, index): EndedJob[] => (item.ranMs === undefined ? [] : [{ id: `j${index}`, queue: item.queue, start: SET_TIME - 100, end: SET_TIME - 100 + item.ranMs, done: false }]));
  return { ...emptyState(TWO, [{ id: "slot", capacity: slots }]), waiting, ended };
});

/** The leaves of the generated terms: each kind of the registry with its defaults, and a seeded sample of the policy space. */
export function termLeaves(registry: PolicyRegistry = POLICIES): PolicyTerm[] {
  const sample = enumerateSpace(policySpace(registry), { mode: "sample", n: 24, seed: seedOf("hybrid leaves") }).map((config): PolicyTerm => ({ config }));
  return [...[...registry.keys()].map((kind) => policyTerm({ kind })), ...sample];
}

/** The limits of each measure of a `dispatch` term, in increasing order. A term takes some of them, in the same order. */
const LIMITS: Readonly<Record<DispatchMeasure, readonly number[]>> = {
  ready: [0, 1, 2, 3, 5],
  blocked: [0, 1, 2, 4],
  running: [0, 1, 2, 4],
  "oldest-wait": [0, 1000, 3000, HOUR, 24 * HOUR],
  utilization: [0.25, 0.5, 0.75, 0.9],
};

/**
 * This function gives the arbitrary of the good terms over a list of leaves, to the depth `depth`.
 * Each combinator of the package can come at each level. A term with a problem of `termProblems` does not come.
 */
export function termArb(depth: number, leaves: readonly PolicyTerm[] = termLeaves(), registry: PolicyRegistry = POLICIES): fc.Arbitrary<PolicyTerm> {
  const leaf = fc.constantFrom(...leaves);
  const { term } = fc.letrec<{ term: PolicyTerm; sequence: PolicyTerm; fallback: PolicyTerm; portfolio: PolicyTerm; dispatch: PolicyTerm }>((tie) => ({
    term: fc.oneof({ maxDepth: depth, depthIdentifier: "term" }, leaf, tie("sequence"), tie("fallback"), tie("portfolio"), tie("dispatch")),
    sequence: fc.tuple(tie("term"), tie("term")).map(([a, b]): PolicyTerm => ({ combinator: "sequence", args: [a, b] })),
    fallback: fc.tuple(tie("term"), tie("term")).map(([a, b]): PolicyTerm => ({ combinator: "fallback", args: [a, b] })),
    portfolio: fc
      .tuple(fc.array(tie("term"), { minLength: 2, maxLength: 4 }), fc.constantFrom(...PORTFOLIO_PICKS))
      .map(([args, pick]): PolicyTerm => ({ combinator: "portfolio", args, spec: { pick: pick === "vote" && args.length < 3 ? "oldest" : pick } })),
    dispatch: fc
      .tuple(fc.array(tie("term"), { minLength: 2, maxLength: 3 }), fc.constantFrom(...DISPATCH_MEASURES))
      .chain(([args, measure]) =>
        fc.subarray([...LIMITS[measure]], { minLength: args.length - 1, maxLength: args.length - 1 }).map((limits): PolicyTerm => ({ combinator: "dispatch", args, spec: { measure, limits } })),
      ),
  }));
  return term.filter((each) => termProblems(each, registry).length === 0);
}
