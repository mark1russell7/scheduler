import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { forwardCase, HOUR } from "../test/forward-inputs.ts";
import { deepFreeze, initialArb, intentsArb, scenarioOf } from "../test/support.ts";
import { explain, type WaitReason } from "./explain.ts";
import { forwardRun } from "./forward.ts";
import { emptyState, type Job, type QueueTree, type SchedulerState } from "./model.ts";
import { comparePlans, PLAN_HORIZON_MS, planPicks, recordTick, type ComparedPick, type ComparedPlan, type PassReason, type Plan, type PlanComparison, type PlannedPick } from "./picks.ts";
import type { PolicySpec } from "./policy.ts";
import { readyJobs, tick } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;

const ONE: QueueTree = { queues: [{ id: "a", share: 1 }], spill: null };
const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "a", size: 1, needs: { slot: 1 }, deps: [], priority: 2, affinity: null, since: T - HOUR, ...extra });
const slots = (capacity: number, waiting: readonly Job[], extra: Partial<SchedulerState> = {}): SchedulerState => ({
  ...emptyState(ONE, [{ id: "slot", capacity }]),
  waiting,
  ...extra,
});

const PRIORITY: PolicySpec = { kind: "strict-priority" };

describe("recordTick", () => {
  it("gives the picks of the tick, and for each pick the rule and the jobs that it passed", () => {
    const before = deepFreeze(
      slots(2, [
        job("big", { needs: { slot: 3 }, since: T - 3 * HOUR }),
        job("old", { since: T - 2 * HOUR }),
        job("urgent", { priority: 0, since: T - HOUR }),
        job("young", { since: T - 10 * MINUTE }),
      ]),
    );
    const result = recordTick(before, PRIORITY, T);
    expect(result.picks).toEqual(tick(before, PRIORITY, T).picks);
    expect(result.records.map((record) => [record.job, record.worker, record.rule.chosen, record.rule.choices])).toEqual([
      ["urgent", null, "urgent", 3],
      ["old", null, "old", 2],
    ]);
    const [first] = result.records;
    expect(first?.rule.policy).toBe("strict-priority");
    expect(first?.passed).toEqual([
      { job: "big", queue: "a", since: T - 3 * HOUR, reasons: [{ kind: "capacity", resource: "slot", claim: 3, capacity: 2 }, { kind: "room", resource: "slot", amount: 3, free: 2 }] },
      { job: "old", queue: "a", since: T - 2 * HOUR, reasons: [{ kind: "policy" }] },
    ]);
    // The job "young" waited less than each pick, so no pick passed it.
    expect(result.records.flatMap((record) => record.passed.map((passed) => passed.job))).not.toContain("young");
  });

  it("gives each job of a group the record of the choice of the group", () => {
    const before = slots(3, [job("solo", { since: T - 2 * HOUR, priority: 3 }), job("g1", { group: "g", priority: 0 }), job("g2", { group: "g", priority: 0 })]);
    const { records } = recordTick(before, PRIORITY, T);
    expect(records.map((record) => [record.job, record.rule.chosen])).toEqual([
      ["g1", "g1"],
      ["g2", "g1"],
      ["solo", "solo"],
    ]);
    expect(records[1]?.passed).toEqual(records[0]?.passed);
    expect(records[0]?.passed.map((passed) => passed.job)).toEqual(["solo"]);
  });

  it("gives the reason of the reservation to a job that the reservation holds back", () => {
    const running = [{ job: job("run", { since: T - 5 * HOUR }), start: T - HOUR }];
    const before = slots(2, [job("big", { needs: { slot: 2 }, since: T - 3 * HOUR }), job("held", { since: T - 2 * HOUR }), job("child", { parent: "run", since: T - MINUTE })], {
      running,
      reservation: { afterMs: 0 },
    });
    const { records } = recordTick(before, { kind: "fifo" }, T);
    expect(records.map((record) => record.job)).toEqual(["child"]);
    expect(records[0]?.passed).toEqual([
      { job: "big", queue: "a", since: T - 3 * HOUR, reasons: [{ kind: "room", resource: "slot", amount: 2, free: 1 }] },
      { job: "held", queue: "a", since: T - 2 * HOUR, reasons: [{ kind: "reservation", job: "big" }] },
    ]);
  });

  it("gives the picks and the state of the tick, and the reasons of the explain query, on seeded scenarios", async () => {
    const policies: readonly PolicySpec[] = [
      { kind: "multiqueue", params: { agingMs: 0 } },
      { kind: "fifo" },
      { kind: "strict-priority" },
      { kind: "lottery" },
      { kind: "backfill" },
      { kind: "fair-share" },
    ];
    const OWN = new Set(["capacity", "room", "safe-order", "reservation"]);
    const own = (reasons: readonly (WaitReason | PassReason)[]): (WaitReason | PassReason)[] => reasons.filter((reason) => OWN.has(reason.kind));
    const initial = fc.tuple(initialArb, fc.option(fc.constantFrom(0, 10 * MINUTE, HOUR), { nil: undefined })).map(([state, afterMs]) => (afterMs === undefined ? state : { ...state, reservation: { afterMs } }));
    await fc.assert(
      fc.property(initial, intentsArb, fc.constantFrom(...policies), (start, intents, policy) => {
        const scenario = scenarioOf(start, policy, intents);
        for (const step of scenario.steps) {
          if (step.event.type !== "tick") continue;
          const result = recordTick(deepFreeze(step.before), policy, step.event.at);
          expect(result.picks).toEqual(step.picks);
          expect(result.state).toEqual(step.state);
          expect(result.records.map((record) => [record.tick, record.at, record.job, record.queue])).toEqual(step.picks.map((pick) => [pick.tick, pick.at, pick.job, pick.queue]));
          const first = result.records[0];
          if (first === undefined) continue;
          // The first step of a tick reads the gate of the state, so its passed jobs have the reasons of the explain query.
          const waits = new Map(explain(step.before, step.event.at).waits.map((wait) => [wait.job, wait.reasons]));
          for (const passed of first.passed) {
            expect(passed.reasons.length).toBeGreaterThan(0);
            // The time of a job with dependencies is the end of its last dependency, if that is later.
            expect(passed.since).toBeLessThanOrEqual(readyJobs(step.before, step.event.at).find((item) => item.id === first.rule.chosen)?.since ?? Number.POSITIVE_INFINITY);
            if (passed.reasons.some((reason) => reason.kind === "policy")) expect(own(waits.get(passed.job) ?? [])).toEqual([]);
            else expect(own(passed.reasons)).toEqual(own(waits.get(passed.job) ?? []));
          }
        }
      }),
      { numRuns: 200, seed: seedOf("pick records explain parity") },
    );
  });
});

describe("planPicks", () => {
  it("gives the plan of the next hour as pick records with the lane of each pick", () => {
    const lane = (id: string, extra: Partial<Job>): Job => job(id, { needs: { lanes: 1 }, since: T, ...extra });
    const plan = planPicks({
      state: {
        ...emptyState(ONE, [{ id: "lanes", capacity: 1 }]),
        waiting: [lane("x", { priority: 1, since: T - HOUR, size: 2 }), lane("y", { priority: 0, size: 0.5 }), lane("late", { priority: 2 })],
      },
      policy: PRIORITY,
      start: T,
      unitMs: HOUR,
      lanes: { resource: "lanes", lanes: [{ id: "L1" }] },
    });
    expect(plan.horizonEnd).toBe(T + PLAN_HORIZON_MS);
    expect(plan.picks.map((pick) => [pick.rank, pick.job, pick.worker, (pick.at - T) / MINUTE, (pick.end - T) / MINUTE])).toEqual([
      [1, "y", "L1", 0, 30],
      [2, "x", "L1", 30, 150],
    ]);
    expect(plan.picks[0]?.passed).toEqual([{ job: "x", queue: "a", since: T - HOUR, reasons: [{ kind: "policy" }] }]);
    expect(plan.picks[1]?.passed).toEqual([]);
    expect(plan.unplanned).toEqual([{ job: "late", reason: { kind: "horizon" } }]);
  });

  it("gives the picks of the forward run, one record for each pick, on the seeded inputs of the forward record", () => {
    for (let index = 0; index < 120; index += 1) {
      const input = forwardCase(index);
      const run = forwardRun(input);
      const plan = planPicks(input);
      expect(plan.picks.map((pick) => [pick.rank, pick.job, pick.queue, pick.worker, pick.at, pick.end, pick.rule.levels])).toEqual(
        run.picks.map((pick) => [pick.rank, pick.job, pick.queue, pick.lane, pick.start, pick.end, pick.levels]),
      );
      expect(plan.unplanned).toEqual(run.unplanned);
      expect(plan.horizonEnd).toBe(run.horizonEnd);
    }
  });

  it("gives the time from which each job can start, and the times of the jobs that run at the start", () => {
    const lane = (id: string, extra: Partial<Job>): Job => job(id, { needs: { lanes: 1 }, ...extra });
    const plan = planPicks({
      state: {
        ...emptyState(ONE, [{ id: "lanes", capacity: 2 }]),
        running: [{ job: job("run", { needs: {}, since: T - 2 * HOUR }), start: T - HOUR }],
        ended: [{ id: "over", queue: "a", start: T - 3 * HOUR, end: T - 20 * MINUTE, done: true }],
        waiting: [lane("after", { size: 0.1, deps: ["over"] }), lane("outer", { size: 0.1, deps: ["far"] }), lane("next", { size: 0.1, deps: ["run", "over"] })],
      },
      policy: PRIORITY,
      start: T,
      unitMs: HOUR,
      lanes: { resource: "lanes", lanes: [{ id: "L1" }, { id: "L2" }] },
      ends: { run: T + 15 * MINUTE },
      outside: { far: T + 5 * MINUTE },
    });
    expect(plan.picks.map((pick) => [pick.job, (pick.since - T) / MINUTE, (pick.at - T) / MINUTE])).toEqual([
      ["after", -20, 0],
      ["outer", 5, 5],
      ["next", 15, 15],
    ]);
    expect(plan.running).toEqual([{ job: "run", queue: "a", worker: null, since: T - 2 * HOUR, at: T - HOUR, end: T + 15 * MINUTE }]);
  });

  it("refuses a bad input with the problems of the forward run", () => {
    expect(() => planPicks({ state: emptyState(ONE, []), policy: { kind: "none" }, start: Number.NaN })).toThrow(/start of the run.*not in the registry/s);
  });
});

/** This function gives a pick of a plan for the tests of the comparison. */
function planned(job: string, rank: number, worker: string | null, start: number, end: number): PlannedPick {
  return { tick: rank - 1, at: start, job, queue: "a", worker, rule: { policy: "fifo", params: {}, levels: [], chosen: job, choices: 1 }, passed: [], rank, since: start, end };
}

const plan = (picks: readonly PlannedPick[]): Plan => ({ start: T, horizonEnd: T + HOUR, running: [], picks, unplanned: [] });

/** The kind that the comparison of two swapped plans gives for each kind. */
const OPPOSITE = { same: "same", earlier: "later", later: "earlier", worker: "worker", end: "end", order: "order", added: "dropped", dropped: "added" } as const;

/** Small ranges, so that many jobs of two drawn plans have the same worker and times, and another rank. */
const rankedPlanArb: fc.Arbitrary<ComparedPlan> = fc
  .uniqueArray(
    fc.record({ job: fc.constantFrom("a", "b", "c", "d", "e", "f"), worker: fc.constantFrom(null, "L1", "L2"), at: fc.constantFrom(T, T + 1), length: fc.constantFrom(1, 2) }),
    { selector: (pick) => pick.job },
  )
  .map((picks) => ({ picks: picks.map(({ length, ...pick }, index): ComparedPick => ({ ...pick, rank: index + 1, end: pick.at + length })) }));

/** This function gives the jobs of the base plan in their order, after the changes of a comparison. */
function orderAfter(base: ComparedPlan, comparison: PlanComparison): string[] {
  const ranks = new Map(base.picks.map((pick) => [pick.job, pick.rank]));
  for (const change of comparison.changes) {
    if (change.kind === "same") continue;
    if (change.other === null) ranks.delete(change.job);
    else ranks.set(change.job, change.other.rank);
  }
  return [...ranks].sort((a, b) => a[1] - b[1]).map(([job]) => job);
}

describe("comparePlans", () => {
  it("gives the change of each job from the base plan to the other plan", () => {
    const base = plan([planned("same", 1, "L1", T, T + 5), planned("early", 2, "L1", T + 10, T + 20), planned("late", 3, "L2", T, T + 9), planned("moved", 4, "L2", T + 9, T + 12), planned("longer", 5, "L1", T + 20, T + 25), planned("gone", 6, "L2", T + 12, T + 13), planned("first", 7, "L1", T + 30, T + 31), planned("second", 8, "L2", T + 30, T + 31)]);
    const other = plan([planned("same", 1, "L1", T, T + 5), planned("early", 2, "L2", T + 5, T + 15), planned("late", 3, "L2", T + 4, T + 13), planned("moved", 4, "L1", T + 9, T + 12), planned("longer", 5, "L1", T + 20, T + 30), planned("new", 6, "L2", T + 13, T + 14), planned("second", 7, "L2", T + 30, T + 31), planned("first", 8, "L1", T + 30, T + 31)]);
    const result = comparePlans(base, other);
    expect(result.changes.map((change) => [change.job, change.kind, change.shiftMs])).toEqual([
      ["same", "same", 0],
      ["early", "earlier", -5],
      ["late", "later", 4],
      ["moved", "worker", 0],
      ["longer", "end", 0],
      ["gone", "dropped", null],
      ["first", "order", 0],
      ["second", "order", 0],
      ["new", "added", null],
    ]);
    expect(result.changes.map((change) => change.rankShift)).toEqual([0, 0, 0, 0, 0, null, 1, -1, null]);
    expect(result.counts).toEqual({ same: 1, earlier: 1, later: 1, worker: 1, end: 1, order: 2, added: 1, dropped: 1 });
    expect(result.changes[1]?.other).toEqual({ rank: 2, worker: "L2", start: T + 5, end: T + 15 });
  });

  it("tells the move of a job that has the same worker and times, and another place in the order", () => {
    const times = { worker: null, at: T, end: T + 5 };
    const base: ComparedPlan = { picks: [{ job: "x", rank: 1, ...times }, { job: "y", rank: 2, ...times }] };
    const other: ComparedPlan = { picks: [{ job: "y", rank: 1, ...times }, { job: "x", rank: 2, ...times }] };
    expect(comparePlans(base, other).changes.map((change) => [change.job, change.kind, change.rankShift, change.shiftMs])).toEqual([
      ["x", "order", 1, 0],
      ["y", "order", -1, 0],
    ]);
  });

  it("holds the laws of a change on seeded drawn plans", async () => {
    await fc.assert(
      fc.property(rankedPlanArb, rankedPlanArb, (base, other) => {
        const self = comparePlans(base, base);
        expect(self.changes.map((change) => [change.kind, change.shiftMs, change.rankShift])).toEqual(base.picks.map(() => ["same", 0, 0]));
        const there = comparePlans(base, other);
        // The changes of the base plan give the order of the other plan.
        expect(orderAfter(base, there)).toEqual(other.picks.map((pick) => pick.job));
        // The swapped comparison has the opposite count of each kind.
        const back = comparePlans(other, base);
        for (const [kind, count] of Object.entries(there.counts)) expect(back.counts[OPPOSITE[kind as keyof typeof OPPOSITE]]).toBe(count);
        expect(back.changes.length).toBe(there.changes.length);
      }),
      { numRuns: 500, seed: seedOf("plan comparison laws") },
    );
  });

  it("refuses a plan that has a job two times", () => {
    const twice = plan([planned("x", 1, "L1", T, T + 5), planned("x", 2, "L2", T + 5, T + 9)]);
    expect(() => comparePlans(twice, plan([]))).toThrow(new RangeError("The base plan has the job x two times."));
    expect(() => comparePlans(plan([]), twice)).toThrow(new RangeError("The other plan has the job x two times."));
  });

  it("gives no change for one plan, and the opposite change when the plans swap, on seeded plans of two policies", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 119 }), fc.constantFrom<PolicySpec>({ kind: "fifo" }, { kind: "strict-priority" }, { kind: "lottery" }), (index, policy) => {
        const input = forwardCase(index);
        const base = planPicks(input);
        const other = planPicks({ ...input, policy });
        const self = comparePlans(base, base);
        expect(self.changes.every((change) => change.kind === "same")).toBe(true);
        const there = comparePlans(base, other);
        const back = new Map(comparePlans(other, base).changes.map((change) => [change.job, change]));
        expect(back.size).toBe(there.changes.length);
        for (const change of there.changes) {
          const reverse = back.get(change.job);
          expect(reverse?.kind).toBe(OPPOSITE[change.kind]);
          expect(reverse?.rankShift ?? null).toBe(change.rankShift === null ? null : -change.rankShift || 0);
          expect(reverse?.shiftMs ?? null).toBe(change.shiftMs === null ? null : -change.shiftMs || 0);
        }
        expect(Object.values(there.counts).reduce((sum, count) => sum + count, 0)).toBe(there.changes.length);
      }),
      { numRuns: 80, seed: seedOf("pick records plan comparison") },
    );
  });
});
