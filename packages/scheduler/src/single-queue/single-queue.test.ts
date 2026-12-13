import { seedOf } from "@mark1russell7/rigor-generators";
import { distinctness, type OutputHashes } from "@mark1russell7/strategy-space";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { emptyState, stateProblems, type EndedJob, type Job, type QueueTree, type SchedulerState } from "../model.ts";
import { POLICIES } from "../policies.ts";
import { POLICY_STAGE, policyProblems, type PolicySpec } from "../policy.ts";
import { applyEvent } from "../replay.ts";
import { tick } from "../tick.ts";
import { EARLIEST_DEADLINE_POLICY, FIFO_POLICY, SHORTEST_JOB_POLICY, SHORTEST_REMAINING_POLICY, SINGLE_QUEUE_POLICIES, STRICT_PRIORITY_POLICY } from "./policy.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ONE: QueueTree = { queues: [{ id: "q", share: 1 }], spill: null };
const TWO: QueueTree = { queues: [{ id: "a", share: 2 }, { id: "b", share: 1 }], spill: null };
const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "q", size: 1, needs: { slot: 1 }, deps: [], priority: 1, affinity: null, since: T, ...extra });
const state = (waiting: readonly Job[], slots: number = waiting.length, extra: Partial<SchedulerState> = {}): SchedulerState => ({
  ...emptyState(ONE, [{ id: "slot", capacity: slots }]),
  waiting,
  ...extra,
});
/** This function gives the ids of the picks of one tick at the given time. */
const order = (before: SchedulerState, policy: PolicySpec, now: number = T): string[] => {
  expect(stateProblems(before)).toEqual([]);
  expect(policyProblems(policy, POLICIES)).toEqual([]);
  return tick(before, policy, now).picks.map((pick) => pick.job);
};

describe("the single-queue policies (R5)", () => {
  it("has each single-queue policy in the registry of the package, and each default is a good policy", () => {
    expect(SINGLE_QUEUE_POLICIES.map((definition) => definition.kind)).toEqual(["fifo", "strict-priority", "shortest-job", "shortest-remaining", "earliest-deadline"]);
    for (const definition of SINGLE_QUEUE_POLICIES) {
      expect(POLICIES.get(definition.kind)).toBe(definition);
      expect(policyProblems({ kind: definition.kind }, POLICIES)).toEqual([]);
    }
  });

  it("first in first out: starts the job that waits longest, and a tie goes to the lower id, not to the order of the list", () => {
    const waiting = [job("new", { since: T }), job("b", { since: T - HOUR }), job("a", { since: T - HOUR }), job("old", { since: T - DAY })];
    expect(order(state(waiting), { kind: FIFO_POLICY.kind })).toEqual(["old", "a", "b", "new"]);
    // A dependency that ended late moves the wait start of a job.
    const late = state([job("x", { since: T - DAY, deps: ["d"] }), job("y", { since: T - HOUR })], 2, { ended: [{ id: "d", queue: "q", start: T - DAY, end: T - MINUTE, done: true }] });
    expect(order(late, { kind: "fifo" })).toEqual(["y", "x"]);
  });

  it("strict priority: starts the lowest priority number first, where first in first out starts the oldest job", () => {
    const waiting = [job("old-low", { since: T - HOUR, priority: 2 }), job("new-high", { since: T, priority: 0 })];
    expect(order(state(waiting, 1), { kind: "fifo" })).toEqual(["old-low"]);
    expect(order(state(waiting, 1), { kind: STRICT_PRIORITY_POLICY.kind })).toEqual(["new-high"]);
  });

  it("strict priority: the aging gives an old job of a low priority its start after a wait of (p - q) * agingMs", () => {
    const waiting = (wait: number): Job[] => [job("low", { since: T - wait, priority: 3 }), job("high", { since: T, priority: 0 })];
    const policy: PolicySpec = { kind: "strict-priority", params: { agingMs: HOUR } };
    expect(order(state(waiting(3 * HOUR - 1), 1), policy)).toEqual(["high"]);
    expect(order(state(waiting(3 * HOUR), 1), policy)).toEqual(["low"]);
  });

  it("strict priority: the aging stops a stream of new jobs of a high priority from starving a job of a low priority", () => {
    // One slot. At each tick, a new job of priority 0 arrives, and the job that runs ends. The job of priority 5 waits.
    const startOf = (agingMs: number, ticks: number): number | null => {
      let current = state([job("low", { priority: 5, since: T })], 1);
      for (let index = 0; index < ticks; index += 1) {
        const at = T + index * MINUTE;
        for (const { job: running } of current.running) current = applyEvent(current, { type: "end", at, job: running.id });
        current = applyEvent(current, { type: "submit", at, job: job(`new/${index}`, { priority: 0, since: at }) });
        const result = tick(current, { kind: "strict-priority", params: { agingMs } }, at);
        if (result.picks.some((pick) => pick.job === "low")) return index;
        current = result.state;
      }
      return null;
    };
    // Each minute of wait lowers the number by 1, so the job starts after 5 minutes: at the tick 5.
    expect(startOf(MINUTE, 50)).toBe(5);
    // With a slow aging, the job does not start in 50 ticks.
    expect(startOf(DAY, 50)).toBeNull();
  });

  it("shortest job first: starts the job with the smallest median size, where first in first out starts the oldest job", () => {
    const waiting = [job("long", { since: T - HOUR, size: 10 }), job("short", { since: T, size: 2 }), job("middle", { since: T, size: 5 })];
    expect(order(state(waiting), { kind: "fifo" })).toEqual(["long", "middle", "short"]);
    expect(order(state(waiting), { kind: SHORTEST_JOB_POLICY.kind })).toEqual(["short", "middle", "long"]);
  });

  it("shortest job first: a high quantile prefers a job with a short tail", () => {
    // The median of the law is 1, but one run in three takes 100.
    const waiting = [job("tail", { since: T - HOUR, size: { family: "recorded", values: [1, 1, 100] } }), job("steady", { since: T, size: 5 })];
    expect(order(state(waiting, 1), { kind: "shortest-job" })).toEqual(["tail"]);
    expect(order(state(waiting, 1), { kind: "shortest-job", params: { estimate: "quantile", p: 0.9 } })).toEqual(["steady"]);
  });

  it("shortest remaining time: a job that ran before and went back to its queue has a smaller rest", () => {
    // The job "back" has the size 10, and it ran for 8 ms before a requeue. Its rest is 2, below the size 5 of "fresh".
    const ended: EndedJob[] = [{ id: "back", queue: "q", start: T - 20, end: T - 12, done: false }];
    const waiting = [job("fresh", { since: T - HOUR, size: 5 }), job("back", { since: T - MINUTE, size: 10 })];
    expect(order(state(waiting, 1, { ended }), { kind: "fifo" })).toEqual(["fresh"]);
    expect(order(state(waiting, 1, { ended }), { kind: "shortest-job" })).toEqual(["fresh"]);
    expect(order(state(waiting, 1, { ended }), { kind: SHORTEST_REMAINING_POLICY.kind })).toEqual(["back"]);
    // A run of 1 ms is 1 unit of size by default, but 100 units with 0.01 ms for each unit. Then the rest of "back" is 0.
    expect(order(state(waiting, 1, { ended: [{ ...ended[0] as EndedJob, end: T - 19 }] }), { kind: "shortest-remaining", params: { unitMs: 0.01 } })).toEqual(["back"]);
    expect(order(state(waiting, 1, { ended: [{ ...ended[0] as EndedJob, end: T - 19 }] }), { kind: "shortest-remaining" })).toEqual(["fresh"]);
  });

  it("earliest deadline first: starts the job with the earliest deadline, and a job with no deadline comes last", () => {
    const waiting = [job("none", { since: T - DAY }), job("later", { since: T, deadline: T + HOUR }), job("soon", { since: T, deadline: T + MINUTE }), job("none2", { since: T - HOUR })];
    expect(order(state(waiting), { kind: "fifo" })).toEqual(["none", "none2", "later", "soon"]);
    expect(order(state(waiting), { kind: EARLIEST_DEADLINE_POLICY.kind })).toEqual(["soon", "later", "none", "none2"]);
  });

  it("finds a deadline that is not a finite number", () => {
    expect(stateProblems(state([job("bad", { deadline: Number.NaN })]))).toEqual(["The job bad has a deadline that is not a finite number."]);
  });
});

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
const setArb: fc.Arbitrary<SchedulerState> = fc.record({ slots: fc.integer({ min: 1, max: 4 }), items: fc.array(itemArb, { minLength: 1, maxLength: 6 }) }).map(({ slots, items }) => {
  const waiting = items.map((item, index): Job => ({
    id: `j${index}`,
    queue: item.queue,
    size: item.size,
    needs: { slot: Math.min(item.slots, slots) },
    deps: [],
    priority: item.priority,
    affinity: null,
    since: T - item.waitHours * HOUR,
    ...(item.deadlineHours === undefined ? {} : { deadline: T + item.deadlineHours * HOUR }),
  }));
  const ended = items.flatMap((item, index): EndedJob[] => (item.ranMs === undefined ? [] : [{ id: `j${index}`, queue: item.queue, start: T - 100, end: T - 100 + item.ranMs, done: false }]));
  return { ...emptyState(TWO, [{ id: "slot", capacity: slots }]), waiting, ended };
});

describe("the distinctness of the registered policies (R5)", () => {
  const states = fc.sample(setArb, { numRuns: 300, seed: seedOf("single-queue distinctness") });
  const inputs = states.map((_, index) => `s${index}`);
  /** This function gives the picks of one tick of each state of the set under a policy, as one text for each state. */
  const hashesOf = (kind: string): OutputHashes => ({
    id: kind,
    stage: POLICY_STAGE,
    outputs: Object.fromEntries(states.map((each, index) => [`s${index}`, tick(each, { kind }, T).picks.map((pick) => pick.job).join(" ")])),
  });

  it("has good states in the seeded set", () => {
    for (const each of states) expect(stateProblems(each)).toEqual([]);
  });

  it("gives other picks for each two registered policies on at least one state of the seeded set", () => {
    const all = [...POLICIES.keys()].map(hashesOf);
    expect(all.length).toBeGreaterThan(1);
    for (const variant of all) {
      const [row] = distinctness(
        all.filter((other) => other.id !== variant.id),
        [variant],
        { inputs },
      );
      expect(row, `the policy ${variant.id}`).toMatchObject({ verdict: "distinct", sameAs: [], undecided: [] });
    }
  });

  it("finds a policy that gives the same picks as a registered policy", () => {
    // The gate of the test fails for a copy of a policy with another kind.
    const copy: OutputHashes = { ...hashesOf("fifo"), id: "fifo-copy" };
    const [row] = distinctness([hashesOf("fifo"), hashesOf("earliest-deadline")], [copy], { inputs });
    expect(row).toMatchObject({ verdict: "same", sameAs: ["fifo"] });
  });
});
