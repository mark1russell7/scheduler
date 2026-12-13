import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { forwardRun } from "../forward.ts";
import { emptyState, stateProblems, type Job, type QueueTree, type Resource, type RunningJob, type SchedulerState } from "../model.ts";
import { POLICIES } from "../policies.ts";
import { policyProblems, policyRegistry, resolvePolicy, type PolicyChoice, type PolicySpec, type PolicyView } from "../policy.ts";
import { tick } from "../tick.ts";
import { BACKFILL_POLICY, reservationOf } from "./policy.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const ONE: QueueTree = { queues: [{ id: "q", share: 1 }], spill: null };
const SLOTS = (capacity: number): Resource[] => [{ id: "slot", capacity }];
/** The backfill policy with sizes in hours. */
const BACKFILL: PolicySpec = { kind: BACKFILL_POLICY.kind, params: { unitMs: HOUR } };

const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "q", size: 1, needs: { slot: 1 }, deps: [], priority: 1, affinity: null, since: T, ...extra });
const state = (resources: readonly Resource[], extra: Partial<SchedulerState> = {}): SchedulerState => ({ ...emptyState(ONE, resources), ...extra });

/** This function gives the ids of the picks of one tick at the time `T`. */
const order = (before: SchedulerState, policy: PolicySpec): string[] => {
  expect(stateProblems(before)).toEqual([]);
  expect(policyProblems(policy, POLICIES)).toEqual([]);
  return tick(before, policy, T).picks.map((pick) => pick.job);
};

/** This function gives the views and the choices of one tick under the backfill policy. */
function decisions(before: SchedulerState, params: PolicySpec["params"]): { readonly view: PolicyView; readonly choice: PolicyChoice | null }[] {
  const seen: { view: PolicyView; choice: PolicyChoice | null }[] = [];
  const resolved = resolvePolicy({ kind: "backfill", params }, POLICIES).params;
  const spy = { ...BACKFILL_POLICY, kind: "spy", next: (view: PolicyView) => {
    const choice = BACKFILL_POLICY.next(view, resolved);
    seen.push({ view, choice });
    return choice;
  } };
  tick(before, { kind: "spy", params }, T, policyRegistry([spy]));
  return seen;
}

/** A job that runs: it needs 3 slots, its size is 3 hours, and it started one hour ago. So its estimated end is in 2 hours. */
const LONG_RUN: RunningJob = { job: job("run", { needs: { slot: 3 }, size: 3, since: T - 2 * HOUR }), start: T - HOUR };

describe("the backfill policy (R5)", () => {
  it("is in the registry of the package, and its default is a good policy", () => {
    expect(POLICIES.get("backfill")).toBe(BACKFILL_POLICY);
    expect(policyProblems({ kind: "backfill" }, POLICIES)).toEqual([]);
  });

  it("starts a later job that ends before the shadow time of the head, where first in first out starts the older job", () => {
    const waiting = [job("head", { needs: { slot: 4 }, since: T - 3 * HOUR }), job("long", { size: 5, since: T - 2 * HOUR }), job("short", { size: 1, since: T - HOUR })];
    const before = state(SLOTS(4), { waiting, running: [LONG_RUN] });
    // The head needs 4 slots. They are free at the estimated end of the run, in 2 hours. The long job ends in 5 hours.
    expect(order(before, BACKFILL)).toEqual(["short"]);
    expect(order(before, { kind: "fifo" })).toEqual(["long"]);
    const [first] = decisions(before, { unitMs: HOUR });
    expect(first === undefined ? undefined : reservationOf(first.view, resolvePolicy(BACKFILL, POLICIES).params)).toMatchObject({ head: { id: "head" }, time: T + 2 * HOUR, extra: { slot: 0 } });
  });

  it("starts a long job only in the extra room: the free room at the shadow time less the claim of the head", () => {
    const longs = [0, 1, 2].map((i) => job(`long${i}`, { size: 5, since: T - 2 * HOUR + i * MINUTE }));
    const before = state(SLOTS(6), { waiting: [job("head", { needs: { slot: 4 }, since: T - 3 * HOUR }), ...longs], running: [LONG_RUN] });
    // At the shadow time 6 slots are free, and the head needs 4. So 2 long jobs start, and the third waits.
    expect(order(before, BACKFILL)).toEqual(["long0", "long1"]);
    expect(order(before, { kind: "fifo" })).toEqual(["long0", "long1", "long2"]);
  });

  it("starts the head at its shadow time in a forward run, where first in first out lets the small jobs pass it", () => {
    const smalls = Array.from({ length: 6 }, (_, i) => job(`small${i}`, { size: 10, since: T - HOUR + i * MINUTE }));
    const waiting = [job("big", { needs: { slot: 3 }, size: 2, since: T - 3 * HOUR }), job("head", { needs: { slot: 4 }, size: 1, since: T - 2 * HOUR }), ...smalls];
    const startOf = (policy: PolicySpec): number | undefined => {
      const run = forwardRun({ state: state(SLOTS(4), { waiting }), policy, start: T, horizonMs: 48 * HOUR, unitMs: HOUR });
      const pick = run.picks.find((each) => each.job === "head");
      return pick === undefined ? undefined : (pick.start - T) / HOUR;
    };
    expect(startOf(BACKFILL)).toBe(2);
    expect(startOf({ kind: "fifo" })).toBe(22);
  });

  it("starts a nested job, and a job that a running job waits for, before the shadow time", () => {
    const parent: RunningJob = { job: job("parent", { needs: { slot: 1 }, claim: { slot: 3 }, size: 1, since: T - 2 * HOUR }), start: T - HOUR };
    const head = job("head", { needs: { slot: 4 }, since: T - 3 * HOUR });
    const nested = job("nested", { parent: "parent", needs: { slot: 2 }, size: 5 });
    expect(order(state(SLOTS(4), { waiting: [head, nested], running: [parent] }), BACKFILL)).toEqual(["nested"]);
    // The nested job waits for the job dep. So dep starts, where the same job with no such tie waits for the head.
    const dep = job("dep", { size: 5, since: T - HOUR });
    expect(order(state(SLOTS(4), { waiting: [head, dep, { ...nested, deps: ["dep"] }], running: [parent] }), BACKFILL)).toEqual(["dep"]);
    expect(order(state(SLOTS(4), { waiting: [head, dep], running: [parent] }), BACKFILL)).toEqual([]);
  });

  it("gives no reservation to a head whose claim is above the capacity, so the jobs after it start in the base order", () => {
    const waiting = [job("huge", { needs: { slot: 9 }, since: T - 3 * HOUR }), job("long", { size: 5, since: T - 2 * HOUR })];
    expect(order(state(SLOTS(4), { waiting, running: [LONG_RUN] }), BACKFILL)).toEqual(["long"]);
  });
});

/** The arbitrary of the states of one tick: running jobs and waiting jobs of the top level, with sizes in hours. */
const stateArb: fc.Arbitrary<SchedulerState> = fc
  .record({
    slots: fc.integer({ min: 1, max: 6 }),
    mem: fc.integer({ min: 2, max: 10 }),
    running: fc.array(fc.record({ slot: fc.integer({ min: 0, max: 3 }), mem: fc.integer({ min: 0, max: 5 }), size: fc.integer({ min: 1, max: 6 }), ranHours: fc.integer({ min: 0, max: 5 }) }), { maxLength: 4 }),
    waiting: fc.array(fc.record({ slot: fc.integer({ min: 0, max: 4 }), mem: fc.integer({ min: 0, max: 6 }), size: fc.integer({ min: 0, max: 8 }), waitMinutes: fc.integer({ min: 0, max: 600 }) }), { minLength: 1, maxLength: 8 }),
  })
  .map(({ slots, mem, running, waiting }) => {
    const free = { slot: slots, mem };
    const runs: RunningJob[] = [];
    running.forEach((each, index) => {
      // A job runs only when it fits, so the state is good.
      if (each.slot > free.slot || each.mem > free.mem) return;
      free.slot -= each.slot;
      free.mem -= each.mem;
      runs.push({ job: job(`r${index}`, { needs: { slot: each.slot, mem: each.mem }, size: each.size, since: T - 9 * HOUR }), start: T - each.ranHours * HOUR });
    });
    const jobs = waiting.map((each, index) => job(`w${index}`, { needs: { slot: each.slot, mem: each.mem }, size: each.size, since: T - each.waitMinutes * MINUTE }));
    return state([{ id: "slot", capacity: slots }, { id: "mem", capacity: mem }], { waiting: jobs, running: runs });
  });

describe("the reservation of the backfill policy", () => {
  it("never moves the shadow time of the head later with a pick after the head", () => {
    const params = resolvePolicy(BACKFILL, POLICIES).params;
    let checked = 0;
    fc.assert(
      fc.property(stateArb, (before) => {
        expect(stateProblems(before)).toEqual([]);
        const steps = decisions(before, { unitMs: HOUR });
        steps.forEach(({ view, choice }, index) => {
          const after = steps[index + 1];
          const reservation = reservationOf(view, params);
          if (choice === null || after === undefined || reservation === undefined) return;
          const chosen = view.ready.find((each) => each.id === choice.job);
          // A pick before the head in the base order is a start of first in first out, not a backfill.
          if (chosen === undefined || chosen.since < reservation.head.since || (chosen.since === reservation.head.since && chosen.id < reservation.head.id)) return;
          const next = reservationOf(after.view, params);
          expect(next?.head.id).toBe(reservation.head.id);
          expect(next?.time ?? Number.NaN).toBeLessThanOrEqual(reservation.time);
          checked += 1;
        });
      }),
      { numRuns: 400, seed: seedOf("backfill reservation") },
    );
    // The seeded set has backfill picks, so the gate examines them.
    expect(checked).toBeGreaterThan(20);
  });

  it("gives the picks of first in first out when each job needs one slot, because no job is blocked while a slot is free", () => {
    fc.assert(
      fc.property(stateArb, (generated) => {
        const before = { ...generated, waiting: generated.waiting.map((each) => ({ ...each, needs: { slot: 1 } })) };
        expect(tick(before, BACKFILL, T).picks).toEqual(tick(before, { kind: "fifo" }, T).picks);
      }),
      { numRuns: 200, seed: seedOf("backfill fifo") },
    );
  });
});
