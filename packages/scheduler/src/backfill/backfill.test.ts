import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { forwardRun } from "../forward.ts";
import { emptyState, stateProblems, type Job, type QueueTree, type Resource, type RunningJob, type SchedulerState } from "../model.ts";
import { POLICIES } from "../policies.ts";
import { policyProblems, policyRegistry, resolvePolicy, type PolicyChoice, type PolicyDefinition, type PolicySpec, type PolicyView } from "../policy.ts";
import { tick } from "../tick.ts";
import { BACKFILL_POLICY, CONSERVATIVE_BACKFILL_POLICY, reservationOf, reservationsOf } from "./policy.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const ONE: QueueTree = { queues: [{ id: "q", share: 1 }], spill: null };
const SLOTS = (capacity: number): Resource[] => [{ id: "slot", capacity }];
/** The backfill policy with sizes in hours. */
const BACKFILL: PolicySpec = { kind: BACKFILL_POLICY.kind, params: { unitMs: HOUR } };
/** The conservative backfill policy with sizes in hours. */
const CONSERVATIVE: PolicySpec = { kind: CONSERVATIVE_BACKFILL_POLICY.kind, params: { unitMs: HOUR } };

const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "q", size: 1, needs: { slot: 1 }, deps: [], priority: 1, affinity: null, since: T, ...extra });
const state = (resources: readonly Resource[], extra: Partial<SchedulerState> = {}): SchedulerState => ({ ...emptyState(ONE, resources), ...extra });

/** This function gives the ids of the picks of one tick at the time `T`. */
const order = (before: SchedulerState, policy: PolicySpec): string[] => {
  expect(stateProblems(before)).toEqual([]);
  expect(policyProblems(policy, POLICIES)).toEqual([]);
  return tick(before, policy, T).picks.map((pick) => pick.job);
};

/** This function gives the views and the choices of one tick under a policy. The default is the backfill policy. */
function decisions(
  before: SchedulerState,
  params: PolicySpec["params"],
  definition: PolicyDefinition = BACKFILL_POLICY,
): { readonly view: PolicyView; readonly choice: PolicyChoice | null }[] {
  const seen: { view: PolicyView; choice: PolicyChoice | null }[] = [];
  const resolved = resolvePolicy({ kind: definition.kind, params }, POLICIES).params;
  const spy = { ...definition, kind: "spy", next: (view: PolicyView) => {
    const choice = definition.next(view, resolved);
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

  it("gives the head the sum of the claims of its group, and starts a later group only when its last end is not after the shadow time", () => {
    const head = job("head", { needs: { slot: 5 }, since: T - 3 * HOUR });
    const pair = (bSize: number, group: boolean): Job[] =>
      [job("a", { size: 1, since: T - 2 * HOUR }), job("b", { size: bSize, since: T - 2 * HOUR })].map((each) => (group ? { ...each, group: "g" } : each));
    // The head waits for the run, which ends in 2 hours. The job b of the group ends in 3 hours, so the group waits.
    expect(order(state(SLOTS(5), { waiting: [head, ...pair(3, true)], running: [LONG_RUN] }), BACKFILL)).toEqual([]);
    expect(order(state(SLOTS(5), { waiting: [head, ...pair(1, true)], running: [LONG_RUN] }), BACKFILL)).toEqual(["a", "b"]);
    expect(order(state(SLOTS(5), { waiting: [head, ...pair(3, false)], running: [LONG_RUN] }), BACKFILL)).toEqual(["a"]);
    // A head of a group holds the room of the whole group. So the long job does not take the extra room.
    const group = [job("g1", { needs: { slot: 2 }, since: T - 3 * HOUR, group: "g" }), job("g2", { needs: { slot: 2 }, since: T - 3 * HOUR, group: "g" })];
    const long = job("long", { size: 5, since: T - HOUR });
    expect(order(state(SLOTS(4), { waiting: [...group, long], running: [LONG_RUN] }), BACKFILL)).toEqual([]);
    const alone = group.map(({ group: _group, ...each }) => each);
    expect(order(state(SLOTS(4), { waiting: [...alone, long], running: [LONG_RUN] }), BACKFILL)).toEqual(["long"]);
  });
});

/** Two runs: r1 holds 2 slots for one more hour, and r2 holds 1 slot for 3 more hours. */
const TWO_RUNS: readonly RunningJob[] = [
  { job: job("r1", { needs: { slot: 2 }, size: 2, since: T - 2 * HOUR }), start: T - HOUR },
  { job: job("r2", { needs: { slot: 1 }, size: 4, since: T - 2 * HOUR }), start: T - HOUR },
];

describe("the conservative backfill policy (R5)", () => {
  it("is in the registry of the package, and its default is a good policy", () => {
    expect(POLICIES.get("conservative-backfill")).toBe(CONSERVATIVE_BACKFILL_POLICY);
    expect(policyProblems({ kind: "conservative-backfill" }, POLICIES)).toEqual([]);
  });

  it("gives a reservation to each waiting job, so a later job does not delay a job after the head, where the EASY backfill starts it", () => {
    const waiting = [
      job("head", { needs: { slot: 4 }, since: T - 3 * HOUR }),
      job("next", { needs: { slot: 3 }, since: T - 2 * HOUR }),
      job("late", { needs: { slot: 1 }, size: 1.5, since: T - HOUR }),
    ];
    const before = state(SLOTS(4), { waiting, running: [...TWO_RUNS] });
    // The head fits when r2 ends in 3 hours. The job next fits when r1 ends in 1 hour, so its reservation is before the head.
    // The job late ends in 1.5 hours. It ends before the shadow time of the head, but it takes the slot of the reservation of next.
    expect(order(before, BACKFILL)).toEqual(["late"]);
    expect(order(before, CONSERVATIVE)).toEqual([]);
    const [first] = decisions(before, { unitMs: HOUR }, CONSERVATIVE_BACKFILL_POLICY);
    const params = resolvePolicy(CONSERVATIVE, POLICIES).params;
    expect(first === undefined ? undefined : Object.fromEntries(reservationsOf(first.view, params))).toEqual({ head: T + 3 * HOUR, next: T + HOUR, late: T + 4 * HOUR });
  });

  it("starts a later job that fits at the tick and delays no reservation", () => {
    const waiting = [job("head", { needs: { slot: 4 }, since: T - 3 * HOUR }), job("short", { needs: { slot: 1 }, size: 0.5, since: T - HOUR })];
    expect(order(state(SLOTS(4), { waiting, running: [...TWO_RUNS] }), CONSERVATIVE)).toEqual(["short"]);
  });

  it("holds the room of a job with an estimate of 0 at its reservation, so a later job does not take that room", () => {
    // The job run holds 2 of the 3 slots for one more hour. The job zero needs the 3 slots, and its estimate is 0.
    const run: RunningJob = { job: job("run", { needs: { slot: 2 }, size: 2, since: T - 2 * HOUR }), start: T - HOUR };
    const waiting = [job("zero", { needs: { slot: 3 }, size: 0, since: T - 2 * HOUR }), job("later", { needs: { slot: 1 }, size: 2, since: T - HOUR })];
    const before = state(SLOTS(3), { waiting, running: [run] });
    // The job later ends in 2 hours, after the reservation of zero in 1 hour. So it does not start.
    // A piece of length 0 holds no room, so without the least length the plan starts later and delays zero by one hour.
    expect(order(before, CONSERVATIVE)).toEqual([]);
    const [first] = decisions(before, { unitMs: HOUR }, CONSERVATIVE_BACKFILL_POLICY);
    const params = resolvePolicy(CONSERVATIVE, POLICIES).params;
    expect(first === undefined ? undefined : Object.fromEntries(reservationsOf(first.view, params))).toEqual({ zero: T + HOUR, later: T + HOUR + 1 });
  });

  it("gives one time to the jobs of a group, and each job of the group keeps its claim until its own end", () => {
    const waiting = [
      job("g1", { needs: { slot: 2 }, size: 1, since: T - 3 * HOUR, group: "g" }),
      job("g2", { needs: { slot: 2 }, size: 3, since: T - 3 * HOUR + MINUTE, group: "g" }),
      job("x", { needs: { slot: 2 }, size: 1, since: T - HOUR }),
      // A job with no needs can start, so the tick asks the policy.
      job("free", { needs: {}, since: T }),
    ];
    const [first] = decisions(state(SLOTS(4), { waiting, running: [LONG_RUN] }), { unitMs: HOUR }, CONSERVATIVE_BACKFILL_POLICY);
    const params = resolvePolicy(CONSERVATIVE, POLICIES).params;
    // The group fits when the run ends in 2 hours. The job g1 ends one hour later, so x fits beside g2 in 3 hours.
    expect(first === undefined ? undefined : Object.fromEntries(reservationsOf(first.view, params))).toEqual({ g1: T + 2 * HOUR, g2: T + 2 * HOUR, x: T + 3 * HOUR, free: T });
  });

  it("starts a nested job, and a job that a running job waits for, before their reservations", () => {
    const parent: RunningJob = { job: job("parent", { needs: { slot: 1 }, claim: { slot: 3 }, size: 1, since: T - 2 * HOUR }), start: T - HOUR };
    const head = job("head", { needs: { slot: 4 }, since: T - 3 * HOUR });
    const nested = job("nested", { parent: "parent", needs: { slot: 2 }, size: 5 });
    expect(order(state(SLOTS(4), { waiting: [head, nested], running: [parent] }), CONSERVATIVE)).toEqual(["nested"]);
    const dep = job("dep", { size: 5, since: T - HOUR });
    expect(order(state(SLOTS(4), { waiting: [head, dep, { ...nested, deps: ["dep"] }], running: [parent] }), CONSERVATIVE)).toEqual(["dep"]);
    expect(order(state(SLOTS(4), { waiting: [head, dep], running: [parent] }), CONSERVATIVE)).toEqual([]);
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
  it("never moves the shadow time of the head later with a pick after the head", async () => {
    const params = resolvePolicy(BACKFILL, POLICIES).params;
    let checked = 0;
    await fc.assert(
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

  it("gives the picks of first in first out when each job needs one slot, because no job is blocked while a slot is free", async () => {
    await fc.assert(
      fc.property(stateArb, (generated) => {
        const before = { ...generated, waiting: generated.waiting.map((each) => ({ ...each, needs: { slot: 1 } })) };
        expect(tick(before, BACKFILL, T).picks).toEqual(tick(before, { kind: "fifo" }, T).picks);
        expect(tick(before, CONSERVATIVE, T).picks).toEqual(tick(before, { kind: "fifo" }, T).picks);
      }),
      { numRuns: 200, seed: seedOf("backfill fifo") },
    );
  });
});

/** The arbitrary of the states of one tick, where some waiting jobs are in one group. */
const groupedArb: fc.Arbitrary<SchedulerState> = fc.tuple(stateArb, fc.integer({ min: 0, max: 3 })).map(([generated, every]) => ({
  ...generated,
  // With 0, no job is in a group. Else each job at an index that is a multiple of `every + 1` is in the group g.
  waiting: generated.waiting.map((each, index) => (every > 0 && index % (every + 1) === 0 ? { ...each, group: "g" } : each)),
}));

describe("the reservations of the conservative backfill policy", () => {
  it("does not move the reservation of a waiting job later with a pick", async () => {
    const params = resolvePolicy(CONSERVATIVE, POLICIES).params;
    let checked = 0;
    let passed = 0;
    await fc.assert(
      fc.property(groupedArb, (before) => {
        expect(stateProblems(before)).toEqual([]);
        const steps = decisions(before, { unitMs: HOUR }, CONSERVATIVE_BACKFILL_POLICY);
        steps.forEach(({ view, choice }, index) => {
          const after = steps[index + 1];
          if (choice === null || after === undefined) return;
          const times = reservationsOf(view, params);
          const next = reservationsOf(after.view, params);
          for (const [id, time] of next) {
            const was = times.get(id);
            if (was !== undefined) expect(time, `the reservation of ${id}`).toBeLessThanOrEqual(was);
          }
          checked += 1;
          // A pick of a job after a waiting job in the base order starts out of order.
          const chosen = view.ready.find((each) => each.id === choice.job);
          const blocked = view.blocked ?? [];
          if (chosen !== undefined && blocked.some((each) => each.group !== chosen.group && (each.since < chosen.since || (each.since === chosen.since && each.id < chosen.id)))) passed += 1;
        });
      }),
      { numRuns: 2000, seed: seedOf("conservative reservations") },
    );
    // The seeded set has picks that start out of order, so the gate examines them.
    // The seed gives 426 picks, and 83 of them start out of order.
    expect(checked).toBeGreaterThan(200);
    expect(passed).toBeGreaterThan(40);
  });

  it("gives other picks than the EASY backfill policy in some seeded states", async () => {
    const states = await fc.sample(stateArb, { numRuns: 1000, seed: seedOf("conservative and easy") });
    const differ = states.filter((before) => {
      const picks = (policy: PolicySpec): string[] => tick(before, policy, T).picks.map((pick) => pick.job);
      return JSON.stringify(picks(BACKFILL)) !== JSON.stringify(picks(CONSERVATIVE));
    });
    // The seed gives 12 states of 1000 with other picks.
    expect(differ.length).toBeGreaterThan(5);
  });
});
