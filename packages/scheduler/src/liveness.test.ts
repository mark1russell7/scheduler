import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { termArb } from "../test/policy-sets.ts";
import { explain } from "./explain.ts";
import { policyTerm, resolveTerm } from "./hybrid.ts";
import { emptyState, stateProblems, type Job, type QueueTree, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { policyRegistry, resolvePolicy, type PolicyDefinition, type ResolvedPolicy } from "./policy.ts";
import { applyEvent } from "./replay.ts";
import { capacityOf, roomOf, safeOrder } from "./room.ts";
import { tickWith, type TickRules } from "./tick.ts";

// The gate of WS-156: with nested jobs and true claims, each job starts and ends within a finite count of ticks.
// The world is a model: each job runs for some ticks, it submits its nested jobs at its start, and it ends after them.

const TICK_MS = 1000;
const TREE: QueueTree = { queues: [{ id: "a", share: 2 }, { id: "b", share: 1 }], spill: null };

/** One job of a generated load, with its nested jobs. */
interface Work {
  readonly mem: number;
  readonly cpu: number;
  /** The count of the ticks that the job runs before it can end. */
  readonly ticks: number;
  /** With `true`, the job submits its nested jobs one at a time: the next one at the end of the one before it. */
  readonly serial: boolean;
  readonly inside: readonly Work[];
}

/** One job of the top level, with the tick of its submit and the index of the job that it depends on. */
interface Arrival {
  readonly work: Work;
  readonly at: number;
  readonly queue: "a" | "b";
  readonly dep: number | null;
}

/** One generated load. */
interface Load {
  readonly mem: number;
  readonly cpu: number;
  readonly reserveAfter: number | null;
  readonly arrivals: readonly Arrival[];
}

/** This function gives the true claim of a job: the most that it and its nested jobs hold together. */
function claimOf(work: Work): { readonly mem: number; readonly cpu: number } {
  const inside = work.inside.map(claimOf);
  const combine = work.serial ? Math.max : (left: number, right: number): number => left + right;
  const mem = inside.reduce((sum, claim) => combine(sum, claim.mem), 0);
  const cpu = inside.reduce((sum, claim) => combine(sum, claim.cpu), 0);
  return { mem: Math.max(work.mem, mem), cpu: Math.max(work.cpu, cpu) };
}

/** This function gives the count of the jobs of a tree. */
function countOf(work: Work): number {
  return 1 + work.inside.reduce((sum, each) => sum + countOf(each), 0);
}

const leafArb = (depth: number): fc.Arbitrary<Work> =>
  fc.record({
    mem: fc.integer({ min: 0, max: 4 }),
    cpu: fc.integer({ min: 0, max: 2 }),
    ticks: fc.integer({ min: 1, max: 3 }),
    serial: fc.boolean(),
    inside: depth <= 0 ? fc.constant([]) : fc.array(leafArb(depth - 1), { maxLength: 3 }),
  });

const loadArb: fc.Arbitrary<Load> = fc
  .record({
    mem: fc.integer({ min: 4, max: 10 }),
    cpu: fc.integer({ min: 2, max: 5 }),
    reserveAfter: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
    arrivals: fc.array(
      fc.record({ work: leafArb(2), at: fc.integer({ min: 0, max: 4 }), queue: fc.constantFrom("a" as const, "b" as const), dep: fc.option(fc.nat(), { nil: null }) }),
      { minLength: 1, maxLength: 6 },
    ),
  })
  .map((load) => {
    // A dependency points to an earlier job of the top level, so the dependencies make no loop.
    // A job arrives at the tick of its dependency or after it, so each dependency is a known job.
    const arrivals: Arrival[] = [];
    load.arrivals.forEach((arrival, index) => {
      const dep = arrival.dep === null || index === 0 ? null : arrival.dep % index;
      const at = dep === null ? arrival.at : Math.max(arrival.at, arrivals[dep]?.at ?? 0);
      arrivals.push({ ...arrival, dep, at });
    });
    return { ...load, arrivals };
  })
  // A true claim above the capacity never fits. The gate is for the loads that can run.
  .filter((load) => load.arrivals.every(({ work }) => claimOf(work).mem <= load.mem && claimOf(work).cpu <= load.cpu));

/** The result of one run of the world. */
interface Run {
  /** The count of the jobs that ended. */
  readonly ended: number;
  /** The count of all jobs of the load. */
  readonly total: number;
  /** The last state. */
  readonly state: SchedulerState;
  /** The problems of the states, the running trees with no safe order and the stuck jobs of the explain query, after each tick. */
  readonly problems: readonly string[];
}

/** The options of one run of the world. */
interface RunOptions {
  /** With `true`, the run asks the explain query for the stuck jobs after each tick. */
  readonly explain?: boolean;
  /** With `true`, the jobs get priorities and deadlines from their work, so the policies that read them make other picks. */
  readonly mixed?: boolean;
}

/** This function gives the priority and the deadline of a job of a mixed run. The values come from the work, so a seed gives the same values. */
function mixOf(work: Work, at: number): Partial<Job> {
  const priority = (work.mem + work.cpu) % 3;
  return work.ticks % 2 === 1 ? { priority, deadline: at + (work.ticks + work.mem) * TICK_MS } : { priority };
}

/** This function runs a load in the world model, with the tick of the package or with other rules. */
function run(load: Load, policy: ResolvedPolicy, rules: TickRules = { safeOrder: true }, options: RunOptions = {}): Run {
  const resources = [
    { id: "mem", capacity: load.mem },
    { id: "cpu", capacity: load.cpu },
  ];
  let state: SchedulerState = { ...emptyState(TREE, resources, seedOf("liveness")), ...(load.reserveAfter === null ? {} : { reservation: { afterMs: load.reserveAfter * TICK_MS } }) };
  const works = new Map<string, Work>();
  const left = new Map<string, number>();
  const next = new Map<string, number>();
  const total = load.arrivals.reduce((sum, arrival) => sum + countOf(arrival.work), 0);
  const problems: string[] = [];
  let ended = 0;
  const jobOf = (id: string, work: Work, queue: string, at: number, extra: Partial<Job>): Job => {
    works.set(id, work);
    const claim = claimOf(work);
    const mix = options.mixed === true ? mixOf(work, at) : {};
    return { id, queue, size: work.ticks, needs: { mem: work.mem, cpu: work.cpu }, claim, deps: [], priority: 1, affinity: null, since: at, ...mix, ...extra };
  };
  const submitInside = (parent: Job, index: number, at: number): void => {
    const work = works.get(parent.id);
    const inside = work?.inside[index];
    if (work === undefined || inside === undefined) return;
    state = applyEvent(state, { type: "submit", at, job: jobOf(`${parent.id}.${index}`, inside, parent.queue, at, { parent: parent.id }) });
    next.set(parent.id, index + 1);
  };
  // Each job runs for its ticks, and a job of each tick ends in the world. The bound is far above the serial time of the load.
  const bound = 8 + 2 * load.arrivals.reduce((sum, arrival) => sum + arrival.at + countOf(arrival.work) * 4, 0);
  for (let tick = 0; tick < bound && ended < total; tick += 1) {
    const at = tick * TICK_MS;
    load.arrivals.forEach((arrival, index) => {
      if (arrival.at !== tick) return;
      const deps = arrival.dep === null ? [] : [`t${arrival.dep}`];
      state = applyEvent(state, { type: "submit", at, job: jobOf(`t${index}`, arrival.work, arrival.queue, at, { deps }) });
    });
    const result = tickWith(state, policy, at, rules);
    state = result.state;
    // Each start keeps a safe order (R15). A subset of trees with a safe order has one too, so one check after the tick covers each start.
    const room = roomOf(capacityOf(state.resources), state.running.map((each) => each.job));
    const unsafe = safeOrder(room.trees, room.capacity).rest;
    if (unsafe.length > 0) problems.push(`tick ${tick}: no safe order reaches the running trees ${unsafe.join(", ")}.`);
    for (const pick of result.picks) {
      const job = state.running.find((each) => each.job.id === pick.job)?.job;
      const work = works.get(pick.job);
      if (job === undefined || work === undefined) continue;
      left.set(job.id, work.ticks);
      if (work.serial) submitInside(job, 0, at);
      else for (let index = 0; index < work.inside.length; index += 1) submitInside(job, index, at);
    }
    for (const each of state.running) left.set(each.job.id, (left.get(each.job.id) ?? 0) - 1);
    // A job ends when its ticks are over and its nested jobs ended. The end of a nested job can end its parent.
    for (let moved = true; moved; ) {
      moved = false;
      const live = new Set([...state.waiting, ...state.running.map((each) => each.job)].map((job) => job.parent));
      for (const { job } of state.running) {
        const work = works.get(job.id);
        if ((left.get(job.id) ?? 0) > 0 || live.has(job.id) || work === undefined || (next.get(job.id) ?? 0) < (work.serial ? work.inside.length : 0)) continue;
        state = applyEvent(state, { type: "end", at, job: job.id });
        ended += 1;
        moved = true;
        const parent = job.parent === undefined ? undefined : state.running.find((each) => each.job.id === job.parent)?.job;
        const parentWork = parent === undefined ? undefined : works.get(parent.id);
        if (parent !== undefined && parentWork?.serial === true) submitInside(parent, next.get(parent.id) ?? 0, at);
        break;
      }
    }
    problems.push(...stateProblems(state).map((problem) => `tick ${tick}: ${problem}`));
    if (options.explain === true) {
      const stuck = explain(state, at).stuck;
      if (stuck.length > 0) problems.push(`tick ${tick}: the explain query gives the stuck jobs ${stuck.join(", ")}.`);
    }
  }
  return { ended, total, state, problems };
}

const MULTIQUEUE = resolvePolicy({ kind: "multiqueue", params: { agingMs: 2000 } }, POLICIES);
const FIRST: ResolvedPolicy = { definition: { kind: "first", params: [], next: (view) => (view.ready[0] === undefined ? null : { job: view.ready[0].id }) }, params: {} };
const LAST: ResolvedPolicy = { definition: { kind: "last", params: [], next: (view) => (view.ready.at(-1) === undefined ? null : { job: view.ready.at(-1)?.id ?? "" }) }, params: {} };

/** Two jobs whose nested jobs need more than the free room when both run: the case of the deadlock. */
const TWO_TREES: Load = {
  mem: 8,
  cpu: 2,
  reserveAfter: null,
  arrivals: [0, 1].map(() => ({ work: { mem: 3, cpu: 0, ticks: 1, serial: false, inside: [{ mem: 6, cpu: 0, ticks: 1, serial: false, inside: [] }] }, at: 0, queue: "a" as const, dep: null })),
};

describe("the liveness of the tick (WS-156)", () => {
  it("runs each job of two nested trees, because the second tree waits for a safe order", () => {
    const result = run(TWO_TREES, FIRST, undefined, { explain: true });
    expect(result.problems).toEqual([]);
    expect(result.ended).toBe(result.total);
  });

  it("deadlocks the two nested trees without the safe-order rule, and the explain query finds the cycle", () => {
    const result = run(TWO_TREES, FIRST, { safeOrder: false });
    expect(result.ended).toBeLessThan(result.total);
    const answer = explain(result.state, 1000 * TICK_MS);
    expect(answer.cycles).toEqual([["t0", "t0.0", "t1", "t1.0"]]);
    expect([...answer.stuck].sort()).toEqual(["t0", "t0.0", "t1", "t1.0"]);
    expect([...answer.unsafe].sort()).toEqual(["t0", "t1"]);
  });

  it("starts and ends each job of each load with nesting and true claims, for each policy", () => {
    fc.assert(
      fc.property(loadArb, fc.constantFrom(MULTIQUEUE, FIRST, LAST), (load, policy) => {
        const result = run(load, policy);
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 300, seed: seedOf("WS-156 liveness") },
    );
  });

  it("finds no stuck job in the explain query after each tick of a load with true claims", () => {
    fc.assert(
      fc.property(loadArb, (load) => {
        const result = run(load, FIRST, undefined, { explain: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 60, seed: seedOf("WS-156 explain") },
    );
  });

  it("fails without the safe-order rule: the gate finds a load that deadlocks", () => {
    const outcome = fc.check(
      fc.property(loadArb, (load) => run(load, FIRST, { safeOrder: false }).ended === countAll(load)),
      { numRuns: 300, seed: seedOf("WS-156 liveness") },
    );
    expect(outcome.failed).toBe(true);
  });
});

describe("the safe order and the liveness of each registered policy (R5, R15)", () => {
  // Each policy of the registry of the package gets its own seeded loads. A new policy gets this gate with no new test.
  it.each([...POLICIES.keys()])("keeps a safe order at each start and ends each job of each load, under the policy %s", (kind) => {
    const policy = resolvePolicy({ kind }, POLICIES);
    fc.assert(
      fc.property(loadArb, (load) => {
        const result = run(load, policy, undefined, { mixed: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 120, seed: seedOf(`registered policy ${kind}`) },
    );
  });

  it("finds the running trees with no safe order without the safe-order rule", () => {
    const result = run(TWO_TREES, FIRST, { safeOrder: false });
    expect(result.problems).toContain("tick 0: no safe order reaches the running trees t0, t1.");
  });
});

describe("the safe order and the liveness of the hybrid policies (R5, R15)", () => {
  // The terms come from a seeded sample over the policies of the registry and a sample of their params, to the depth 2.
  it("keeps a safe order at each start and ends each job of each load, under each generated hybrid", () => {
    fc.assert(
      fc.property(loadArb, termArb(2), (load, term) => {
        const result = run(load, resolveTerm(term), undefined, { mixed: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 300, seed: seedOf("hybrid liveness") },
    );
  });

  it("ends each job under a backfill inside a sequence, because the view of the second part keeps the jobs that a running tree waits for", () => {
    // The tree t3 of the queue b starts at the tick 0, and its nested job t3.0 waits. The head t1 of the queue a needs the room of t3.
    // At the tick 1, the first-in-first-out policy chooses the long job t2 of the queue a, and the backfill policy holds t2 for the head.
    // Without the nested job t3.0 in the view of the backfill policy, no job starts again.
    const load: Load = {
      mem: 4,
      cpu: 2,
      reserveAfter: null,
      arrivals: [
        { work: { mem: 2, cpu: 0, ticks: 1, serial: false, inside: [] }, at: 0, queue: "a", dep: null },
        { work: { mem: 4, cpu: 0, ticks: 1, serial: false, inside: [] }, at: 0, queue: "a", dep: null },
        { work: { mem: 3, cpu: 0, ticks: 5, serial: false, inside: [] }, at: 0, queue: "a", dep: null },
        { work: { mem: 1, cpu: 0, ticks: 1, serial: false, inside: [{ mem: 1, cpu: 0, ticks: 1, serial: false, inside: [] }] }, at: 0, queue: "b", dep: null },
      ],
    };
    const term = { combinator: "sequence", args: [policyTerm({ kind: "fifo" }), policyTerm({ kind: "backfill" })] };
    const result = run(load, resolveTerm(term), undefined, { explain: true });
    expect(result.problems).toEqual([]);
    expect(result.ended).toBe(result.total);
    fc.assert(
      fc.property(loadArb, (each) => {
        const seeded = run(each, resolveTerm(term), undefined, { mixed: true });
        expect(seeded.problems).toEqual([]);
        expect(seeded.ended).toBe(seeded.total);
      }),
      { numRuns: 200, seed: seedOf("hybrid backfill liveness") },
    );
  });

  it("fails for a hybrid that starves a queue: the gate finds a load that does not end", () => {
    // The part hold refuses each job of the queue b. In a sequence after fifo, it holds the queue b each time fifo chooses it.
    const hold: PolicyDefinition = { kind: "hold", params: [], next: (view) => {
      const job = view.ready.find((each) => each.queue !== "b");
      return job === undefined ? null : { job: job.id };
    } };
    const registry = policyRegistry([...POLICIES.values(), hold]);
    const term = { combinator: "sequence", args: [policyTerm({ kind: "fifo" }), policyTerm({ kind: "hold" })] };
    const outcome = fc.check(
      fc.property(loadArb, (load) => run(load, resolveTerm(term, registry)).ended === countAll(load)),
      { numRuns: 300, seed: seedOf("hybrid liveness") },
    );
    expect(outcome.failed).toBe(true);
  });
});

/** This function gives the count of all jobs of a load. */
function countAll(load: Load): number {
  return load.arrivals.reduce((sum, arrival) => sum + countOf(arrival.work), 0);
}
