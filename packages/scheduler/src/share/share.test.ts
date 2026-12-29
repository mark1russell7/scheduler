import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { forwardRun } from "../forward.ts";
import { emptyState, stateProblems, type EndedJob, type Job, type QueueTree, type Resource, type RunningJob, type SchedulerState } from "../model.ts";
import { POLICIES } from "../policies.ts";
import { policyProblems, type PolicySpec, type PolicyView } from "../policy.ts";
import { tick } from "../tick.ts";
import { DRF_POLICY, FAIR_SHARE_POLICY, LOTTERY_POLICY, SHARE_POLICIES, STRIDE_POLICY, decayedUsage } from "./policy.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const TWO: QueueTree = { queues: [{ id: "a", share: 1 }, { id: "b", share: 1 }], spill: null };
const THREE_TO_ONE: QueueTree = { queues: [{ id: "a", share: 3 }, { id: "b", share: 1 }], spill: null };
const NESTED: QueueTree = {
  queues: [
    { id: "g", share: 1, queues: [{ id: "g.x", share: 3 }, { id: "g.y", share: 1 }] },
    { id: "b", share: 1 },
  ],
  spill: null,
};
const SLOTS = (capacity: number): Resource[] => [{ id: "slot", capacity }];

const job = (id: string, queue: string, extra: Partial<Job> = {}): Job => ({ id, queue, size: 1, needs: { slot: 1 }, deps: [], priority: 1, affinity: null, since: T, ...extra });
const ended = (id: string, queue: string, start: number, end: number): EndedJob => ({ id, queue, start, end, done: true });
const state = (tree: QueueTree, resources: readonly Resource[], extra: Partial<SchedulerState> = {}): SchedulerState => ({ ...emptyState(tree, resources), ...extra });

/** This function gives the ids of the picks of one tick at the time `T`. */
const order = (before: SchedulerState, policy: PolicySpec): string[] => {
  expect(stateProblems(before)).toEqual([]);
  expect(policyProblems(policy, POLICIES)).toEqual([]);
  return tick(before, policy, T).picks.map((pick) => pick.job);
};

/** This function gives `count` waiting jobs of a queue, each with the size of one hour. */
const many = (queue: string, count: number): Job[] => Array.from({ length: count }, (_, i) => job(`${queue}/${String(i).padStart(3, "0")}`, queue, { size: 1 }));

/** This function gives the count of the picks of each queue of a forward run of 60 hours. Each job runs for one hour. */
function forwardCounts(policy: PolicySpec, slots: number, seed = 0): { readonly a: number; readonly b: number } {
  const before = state(THREE_TO_ONE, SLOTS(slots), { waiting: [...many("a", 200), ...many("b", 100)], seed });
  const run = forwardRun({ state: before, policy, start: T, horizonMs: 60 * HOUR, unitMs: HOUR });
  const a = run.picks.filter((pick) => pick.queue === "a").length;
  return { a, b: run.picks.length - a };
}

describe("the share policies (R5)", () => {
  it("has each share policy in the registry of the package, and each default is a good policy", () => {
    expect(SHARE_POLICIES.map((definition) => definition.kind)).toEqual(["fair-share", "stride", "lottery", "drf"]);
    for (const definition of SHARE_POLICIES) {
      expect(POLICIES.get(definition.kind)).toBe(definition);
      expect(policyProblems({ kind: definition.kind }, POLICIES)).toEqual([]);
    }
  });

  it("starts the lowest priority number first inside a queue, then the job that waits longest, then the lower id", () => {
    const waiting = [job("a/new", "a", { priority: 0 }), job("a/low", "a", { priority: 2, since: T - DAY }), job("a/b", "a", { since: T - HOUR }), job("a/a", "a", { since: T - HOUR })];
    const one: QueueTree = { queues: [{ id: "a", share: 1 }], spill: null };
    for (const definition of SHARE_POLICIES) expect(order(state(one, SLOTS(4), { waiting }), { kind: definition.kind })).toEqual(["a/new", "a/a", "a/b", "a/low"]);
  });
});

describe("the decayed usage of the fair-share policy", () => {
  it("gives the usage of a run as the integral of the decay, per half-life over ln 2", () => {
    // A run of one half-life that ends now gives 1 - 1/2. The same run one half-life ago gives half of it.
    expect(decayedUsage(T - HOUR, T, T, HOUR)).toBeCloseTo(0.5, 12);
    expect(decayedUsage(T - 2 * HOUR, T - HOUR, T, HOUR)).toBeCloseTo(0.25, 12);
    // A run that never stops goes to the usage 1. The part of a run after now does not count.
    expect(decayedUsage(T - 1000 * HOUR, T, T, HOUR)).toBeCloseTo(1, 12);
    expect(decayedUsage(T - HOUR, T + 5 * HOUR, T, HOUR)).toBeCloseTo(0.5, 12);
    expect(decayedUsage(T + HOUR, T + 2 * HOUR, T, HOUR)).toBe(0);
    expect(decayedUsage(T, T - HOUR, T, HOUR)).toBe(0);
    expect(decayedUsage(Number.NaN, T, T, HOUR)).toBe(0);
  });

  it("adds the usage of two parts of a run, and halves the usage of a run each half-life", async () => {
    const timeArb = fc.integer({ min: 0, max: 30 * DAY });
    await fc.assert(
      fc.property(timeArb, timeArb, timeArb, fc.integer({ min: 1, max: 10 * DAY }), fc.integer({ min: 0, max: 10 * DAY }), (a, b, c, halfLife, later) => {
        const [start, middle, end] = [a, b, c].sort((x, y) => x - y) as [number, number, number];
        const now = T;
        const whole = decayedUsage(T - end, T - start, now, halfLife);
        expect(decayedUsage(T - end, T - middle, now, halfLife) + decayedUsage(T - middle, T - start, now, halfLife)).toBeCloseTo(whole, 9);
        expect(decayedUsage(T - end, T - start, now + later, halfLife)).toBeCloseTo(whole * 2 ** (-later / halfLife), 9);
        expect(whole).toBeGreaterThanOrEqual(0);
        expect(whole).toBeLessThanOrEqual(1);
      }),
      { numRuns: 300, seed: seedOf("decayed usage") },
    );
  });
});

describe("the fair-share policy", () => {
  it("starts the job of the queue with less decayed usage, and a short half-life forgets the usage", () => {
    const history = [ended("a/old", "a", T - 3 * HOUR, T - HOUR), ended("b/old", "b", T - 2 * HOUR, T - HOUR)];
    const before = state(TWO, SLOTS(1), { waiting: [job("a/1", "a"), job("b/1", "b")], ended: history });
    expect(order(before, { kind: FAIR_SHARE_POLICY.kind })).toEqual(["b/1"]);
    // With a half-life of one millisecond, the usage is 0 for each queue: the tie goes to the first queue.
    expect(order(before, { kind: "fair-share", params: { halfLifeMs: 1 } })).toEqual(["a/1"]);
  });

  it("counts the running jobs of a queue, so the picks of one tick follow the shares", () => {
    const waiting = [...many("a", 6), ...many("b", 6)];
    expect(order(state(THREE_TO_ONE, SLOTS(8), { waiting }), { kind: "fair-share" })).toEqual(["a/000", "b/000", "a/001", "a/002", "a/003", "b/001", "a/004", "a/005"]);
  });

  it("gives the picks of a forward run near the shares 3 to 1, with one slot and with four slots", () => {
    for (const slots of [1, 4]) {
      const counts = forwardCounts({ kind: "fair-share" }, slots);
      expect(counts.a / counts.b, `${slots} slots`).toBeGreaterThan(2.6);
      expect(counts.a / counts.b, `${slots} slots`).toBeLessThan(3.4);
    }
  });
});

describe("the stride policy", () => {
  it("starts the job of the queue with the lowest pass, and the window decides which ended runs count", () => {
    const shares: QueueTree = { queues: [{ id: "a", share: 2 }, { id: "b", share: 1 }], spill: null };
    const history = [ended("a/x", "a", T - 3 * HOUR, T - 2 * HOUR), ended("a/y", "a", T - 2 * HOUR, T - HOUR)];
    const before = state(shares, SLOTS(1), { waiting: [job("a/1", "a"), job("b/1", "b")], ended: history });
    // The pass of a is (2 + 1) / 2 and the pass of b is (0 + 1) / 1.
    expect(order(before, { kind: STRIDE_POLICY.kind })).toEqual(["b/1"]);
    // With a window of 0, no ended run counts: the pass of a is 1 / 2.
    expect(order(before, { kind: "stride", params: { windowMs: 0 } })).toEqual(["a/1"]);
  });

  it("applies the passes on each level of a tree of queues", () => {
    const waiting = ["g.x", "g.y", "b"].flatMap((queue) => many(queue, 4));
    const picks = order(state(NESTED, SLOTS(8), { waiting }), { kind: "stride" });
    const count = (queue: string): number => picks.filter((id) => id.startsWith(`${queue}/`)).length;
    expect([count("g.x"), count("g.y"), count("b")]).toEqual([3, 1, 4]);
  });

  it("gives the picks of a forward run near the shares 3 to 1, with one slot and with four slots", () => {
    for (const slots of [1, 4]) {
      const counts = forwardCounts({ kind: "stride" }, slots);
      expect(counts.a / counts.b, `${slots} slots`).toBeGreaterThan(2.6);
      expect(counts.a / counts.b, `${slots} slots`).toBeLessThan(3.4);
    }
  });
});

describe("the lottery policy", () => {
  /** This function gives the view of one pick with one ready job in each leaf queue. */
  const viewOf = (tree: QueueTree, queues: readonly string[], seed: number): PolicyView => ({
    now: T,
    tree,
    ready: queues.map((queue) => job(`${queue}/1`, queue)),
    running: [],
    ended: [],
    resources: SLOTS(4),
    free: { slot: 4 },
    warm: [],
    seed,
  });

  it("gives the same pick for the same seed, and only a queue with a ready job", () => {
    const view = viewOf(THREE_TO_ONE, ["a", "b"], 42);
    expect(LOTTERY_POLICY.next(view, {})).toEqual(LOTTERY_POLICY.next(view, {}));
    expect(LOTTERY_POLICY.next({ ...view, ready: [job("b/1", "b")] }, {})).toEqual({ job: "b/1" });
    expect(LOTTERY_POLICY.next({ ...view, ready: [] }, {})).toBeNull();
  });

  it("gives each queue a part of the seeded picks near its share, on each level of a tree", () => {
    const picks = 4000;
    const counts = new Map<string, number>();
    for (let index = 0; index < picks; index += 1) {
      const choice = LOTTERY_POLICY.next(viewOf(NESTED, ["g.x", "g.y", "b"], seedOf(`lottery ${index}`)), {});
      counts.set(choice?.job ?? "none", (counts.get(choice?.job ?? "none") ?? 0) + 1);
    }
    // The chance of g.x is 1/2 * 3/4, of g.y 1/2 * 1/4, and of b 1/2. The tolerance is above four standard deviations.
    expect(Math.abs((counts.get("g.x/1") ?? 0) / picks - 0.375)).toBeLessThan(0.035);
    expect(Math.abs((counts.get("g.y/1") ?? 0) / picks - 0.125)).toBeLessThan(0.025);
    expect(Math.abs((counts.get("b/1") ?? 0) / picks - 0.5)).toBeLessThan(0.035);
  });

  it("gives the picks of a forward run near the shares 3 to 1", () => {
    for (const seed of [1, 2, 3]) {
      const counts = forwardCounts({ kind: "lottery" }, 4, seed);
      expect(counts.a / (counts.a + counts.b), `seed ${seed}`).toBeGreaterThan(0.65);
      expect(counts.a / (counts.a + counts.b), `seed ${seed}`).toBeLessThan(0.85);
    }
  });
});

describe("the dominant resource fairness policy", () => {
  const resources: Resource[] = [{ id: "cpu", capacity: 10 }, { id: "mem", capacity: 100 }];
  const running: RunningJob[] = [
    // The queue a holds half of the memory. The queue b holds 3 of 10 processors.
    { job: job("a/run", "a", { needs: { cpu: 1, mem: 50 } }), start: T - HOUR },
    { job: job("b/run", "b", { needs: { cpu: 3, mem: 10 } }), start: T - HOUR },
  ];
  const waiting = [job("a/1", "a", { needs: { cpu: 1, mem: 1 } }), job("b/1", "b", { needs: { cpu: 1, mem: 1 } })];

  it("starts the job of the queue with the lowest dominant share, where the fair-share policy counts jobs", () => {
    const before = state(TWO, resources, { waiting, running });
    expect(order({ ...before }, { kind: DRF_POLICY.kind }).at(0)).toBe("b/1");
    expect(order(before, { kind: "fair-share" }).at(0)).toBe("a/1");
    // With the share 2, the dominant share of a per share is 0.25: below 0.3 of b.
    const weighted: QueueTree = { queues: [{ id: "a", share: 2 }, { id: "b", share: 1 }], spill: null };
    expect(order(state(weighted, resources, { waiting, running }), { kind: "drf" }).at(0)).toBe("a/1");
  });

  it("gives the picks of a forward run near the shares 3 to 1", () => {
    const counts = forwardCounts({ kind: "drf" }, 4);
    expect(counts.a / counts.b).toBeGreaterThan(2.6);
    expect(counts.a / counts.b).toBeLessThan(3.4);
  });
});
