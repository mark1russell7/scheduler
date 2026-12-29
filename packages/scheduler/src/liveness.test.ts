import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { termArb } from "../test/policy-sets.ts";
import { explain } from "./explain.ts";
import { policyTerm, resolveTerm } from "./hybrid.ts";
import type { LoanEnd } from "./loan.ts";
import { emptyState, stateProblems, type Job, type QueueTree, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { policyRegistry, resolvePolicy, type PolicyDefinition, type ResolvedPolicy } from "./policy.ts";
import { applyEvent } from "./replay.ts";
import { capacityOf, extrasOf, roomOf, safeOrder, startFacts } from "./room.ts";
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
  /** The count of the starts with a loan. */
  readonly lent: number;
  /** The ends of the loans, in their order. */
  readonly loanEnds: readonly LoanEnd[];
}

/** The options of one run of the world. */
interface RunOptions {
  /** With `true`, the run asks the explain query for the stuck jobs after each tick. */
  readonly explain?: boolean;
  /** With `true`, the jobs get priorities and deadlines from their work, so the policies that read them make other picks. */
  readonly mixed?: boolean;
  /** With `true`, some jobs get a group by the rule of `gangOf` and `topGroups`. The run checks that each group starts together. */
  readonly gangs?: boolean;
  /**
   * With `true`, some jobs get a reserve or the time of a loan by the rule of `brokerOf`. Before each tick, the world measures the room that the running jobs do not use.
   * A job with a loan submits its nested jobs at its start too. A run that a loan stopped starts again from its beginning.
   */
  readonly broker?: boolean;
}

/** This function tells if a job of the world gets a group: the rule reads the work only, so a seed gives the same groups. */
function gangOf(work: Work): boolean {
  return (work.mem + work.ticks) % 2 === 0;
}

/** The group of one job of the top level in a run with groups, and the queue of the group. */
interface TopGroup {
  readonly group: string;
  readonly queue: "a" | "b";
}

/**
 * This function gives the group of each job of the top level in a run with groups, by the index of the arrival.
 * The jobs of one group arrive at the same tick, and the sum of their true claims fits the capacity.
 * Each job of the group goes to the queue of the first job of the group.
 * A job of such a group has no dependency in the run, so the group does not wait for itself. Other jobs can depend on it.
 */
function topGroups(load: Load): Map<number, TopGroup> {
  const sets = new Map<string, { indexes: number[]; queue: "a" | "b"; mem: number; cpu: number }>();
  load.arrivals.forEach((arrival, index) => {
    if (!gangOf(arrival.work)) return;
    const key = `g${arrival.at}`;
    const set = sets.get(key) ?? { indexes: [], queue: arrival.queue, mem: 0, cpu: 0 };
    const claim = claimOf(arrival.work);
    if (set.mem + claim.mem > load.mem || set.cpu + claim.cpu > load.cpu) return;
    sets.set(key, { ...set, indexes: [...set.indexes, index], mem: set.mem + claim.mem, cpu: set.cpu + claim.cpu });
  });
  const groups = new Map<number, TopGroup>();
  for (const [group, set] of sets) if (set.indexes.length > 1) for (const index of set.indexes) groups.set(index, { group, queue: set.queue });
  return groups;
}

/** This function gives the problems of the starts of one tick: a group whose waiting jobs did not all start, when one of them started. */
function partStarts(before: SchedulerState, picks: readonly { readonly job: string }[], tick: number): string[] {
  const running = new Set(before.running.map((each) => each.job.id));
  const started = new Set(picks.map((pick) => pick.job));
  const groups = new Map<string, string[]>();
  for (const job of before.waiting) if (job.group !== undefined && !running.has(job.id)) groups.set(job.group, [...(groups.get(job.group) ?? []), job.id]);
  const problems: string[] = [];
  for (const [group, members] of groups) {
    const count = members.filter((id) => started.has(id)).length;
    if (count > 0 && count < members.length) problems.push(`tick ${tick}: ${count} of the ${members.length} jobs of the group ${group} started.`);
  }
  return problems;
}

/** This function gives the reserve and the time of a loan of a job of a run with a broker. The values come from the work, so a seed gives the same values. */
function brokerOf(work: Work): Partial<Job> {
  const reserve = (work.mem + work.cpu) % 3 === 0 ? { reserve: { mem: 1 + (work.ticks % 3) } } : {};
  return { ...reserve, ...((work.mem * 2 + work.ticks) % 4 === 0 ? {} : { loanMs: (1 + (work.cpu % 3)) * TICK_MS }) };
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
  const groups = options.gangs === true ? topGroups(load) : new Map<number, TopGroup>();
  let ended = 0;
  let lent = 0;
  const borrowers = new Set<string>();
  const loanEnds: LoanEnd[] = [];
  const jobOf = (id: string, work: Work, queue: string, at: number, extra: Partial<Job>): Job => {
    works.set(id, work);
    const claim = claimOf(work);
    const mix = { ...(options.mixed === true ? mixOf(work, at) : {}), ...(options.broker === true ? brokerOf(work) : {}) };
    return { id, queue, size: work.ticks, needs: { mem: work.mem, cpu: work.cpu }, claim, deps: [], priority: 1, affinity: null, since: at, ...mix, ...extra };
  };
  const submitInside = (parent: Job, index: number, at: number): void => {
    const work = works.get(parent.id);
    const inside = work?.inside[index];
    if (work === undefined || inside === undefined) return;
    // In a run with groups, the parallel nested jobs of some jobs are one group. The true claim of the parent covers their sum.
    const group = options.gangs === true && !work.serial && work.inside.length > 1 && gangOf(work) ? { group: `${parent.id}/g` } : {};
    state = applyEvent(state, { type: "submit", at, job: jobOf(`${parent.id}.${index}`, inside, parent.queue, at, { parent: parent.id, ...group }) });
    next.set(parent.id, index + 1);
  };
  // Each job runs for its ticks, and a job of each tick ends in the world. The bound is far above the serial time of the load.
  // Each job can lose one run to a loan, so a run with a broker gets two times the bound.
  const bound = (options.broker === true ? 2 : 1) * (8 + 2 * load.arrivals.reduce((sum, arrival) => sum + arrival.at + countOf(arrival.work) * 4, 0));
  for (let tick = 0; tick < bound && ended < total; tick += 1) {
    const at = tick * TICK_MS;
    load.arrivals.forEach((arrival, index) => {
      if (arrival.at !== tick) return;
      const top = groups.get(index);
      const deps = arrival.dep === null || top !== undefined ? [] : [`t${arrival.dep}`];
      const job = top === undefined ? jobOf(`t${index}`, arrival.work, arrival.queue, at, { deps }) : jobOf(`t${index}`, arrival.work, top.queue, at, { deps, group: top.group });
      state = applyEvent(state, { type: "submit", at, job });
    });
    if (options.broker === true) {
      // The measure changes from tick to tick: a job uses all, a half or none of its room. A job with a loan is not in the measure.
      const amounts: Record<string, number> = { mem: 0, cpu: 0 };
      state.running.forEach(({ job, loan }, index) => {
        if (loan === undefined) for (const key of ["mem", "cpu"]) amounts[key] = (amounts[key] ?? 0) + ((job.needs[key] ?? 0) * ((tick + index) % 3)) / 2;
      });
      state = applyEvent(state, { type: "lendable", at, amounts });
    }
    const result = tickWith(state, policy, at, rules);
    for (const pick of result.picks) {
      if (pick.loan === undefined) continue;
      lent += 1;
      if (borrowers.has(pick.job)) problems.push(`tick ${tick}: the job ${pick.job} gets a second loan.`);
      borrowers.add(pick.job);
    }
    for (const { job, loan } of result.state.running) if (loan !== undefined && loan.until <= at) problems.push(`tick ${tick}: the job ${job.id} runs on a loan after its end.`);
    loanEnds.push(...(result.loanEnds ?? []));
    // A run that a loan stopped has no nested job in the run. Its nested jobs wait, and they start inside its next run.
    if (options.gangs === true) problems.push(...partStarts(state, result.picks, tick));
    state = result.state;
    // Each start keeps a safe order (R15). A subset of trees with a safe order has one too, so one check after the tick covers each start.
    // A job with a loan and a job that needs no more room than its reserve gives are not in the order, because each of them ends.
    const room = roomOf(capacityOf(state.resources), state.running.map((each) => each.job), extrasOf(state.running));
    const unsafe = safeOrder(room.lasting.trees, room.capacity).rest;
    // The jobs hold at most the capacity, the largest reserve of a running job, and the room to lend of a resource with a loan.
    for (const { id, capacity } of state.resources) {
      const reserve = Math.max(0, ...state.running.map((each) => each.job.reserve?.[id] ?? 0));
      const lends = state.running.some((each) => (each.loan?.amounts[id] ?? 0) > 0) ? (state.lendable?.[id] ?? 0) : 0;
      if ((room.used[id] ?? 0) > capacity + reserve + lends) problems.push(`tick ${tick}: the jobs hold ${room.used[id] ?? 0} of ${id}, more than the room of ${capacity + reserve + lends}.`);
    }
    if (unsafe.length > 0) problems.push(`tick ${tick}: no safe order reaches the running trees ${unsafe.join(", ")}.`);
    for (const pick of result.picks) {
      const job = state.running.find((each) => each.job.id === pick.job)?.job;
      const work = works.get(pick.job);
      if (job === undefined || work === undefined) continue;
      left.set(job.id, work.ticks);
      // The nested jobs of a stopped run wait already.
      if (next.has(job.id)) continue;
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
  return { ended, total, state, problems, lent, loanEnds };
}

const multiqueue = (): ResolvedPolicy => resolvePolicy({ kind: "multiqueue", params: { agingMs: 2000 } }, POLICIES);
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

  it("starts and ends each job of each load with nesting and true claims, for each policy", async () => {
    await fc.assert(
      fc.property(loadArb, fc.constantFrom(multiqueue(), FIRST, LAST), (load, policy) => {
        const result = run(load, policy);
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 300, seed: seedOf("WS-156 liveness") },
    );
  });

  it("finds no stuck job in the explain query after each tick of a load with true claims", async () => {
    await fc.assert(
      fc.property(loadArb, (load) => {
        const result = run(load, FIRST, undefined, { explain: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 60, seed: seedOf("WS-156 explain") },
    );
  });

  it("fails without the safe-order rule: the gate finds a load that deadlocks", async () => {
    const outcome = fc.assert(
      fc.property(loadArb, (load) => run(load, FIRST, { safeOrder: false }).ended === countAll(load)),
      { numRuns: 300, seed: seedOf("WS-156 liveness"), endOnFailure: true },
    );
    await expect(outcome).rejects.toThrow(/^Property failed after \d+ tests/);
  });
});

describe("the safe order and the liveness of each registered policy (R5, R15)", () => {
  // Each policy of the registry of the package gets its own seeded loads. A new policy gets this gate with no new test.
  it.each([...POLICIES.keys()])("keeps a safe order at each start and ends each job of each load, under the policy %s", async (kind) => {
    const policy = resolvePolicy({ kind }, POLICIES);
    await fc.assert(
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
  it("keeps a safe order at each start and ends each job of each load, under each generated hybrid", async () => {
    await fc.assert(
      fc.property(loadArb, termArb(2), (load, term) => {
        const result = run(load, resolveTerm(term), undefined, { mixed: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 300, seed: seedOf("hybrid liveness") },
    );
  });

  it("ends each job under a backfill inside a sequence, because the view of the second part keeps the jobs that a running tree waits for", async () => {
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
    await fc.assert(
      fc.property(loadArb, (each) => {
        const seeded = run(each, resolveTerm(term), undefined, { mixed: true });
        expect(seeded.problems).toEqual([]);
        expect(seeded.ended).toBe(seeded.total);
      }),
      { numRuns: 200, seed: seedOf("hybrid backfill liveness") },
    );
  });

  it("fails for a hybrid that starves a queue: the gate finds a load that does not end", async () => {
    // The part hold refuses each job of the queue b. In a sequence after fifo, it holds the queue b each time fifo chooses it.
    const hold: PolicyDefinition = { kind: "hold", params: [], next: (view) => {
      const job = view.ready.find((each) => each.queue !== "b");
      return job === undefined ? null : { job: job.id };
    } };
    const registry = policyRegistry([...POLICIES.values(), hold]);
    const term = { combinator: "sequence", args: [policyTerm({ kind: "fifo" }), policyTerm({ kind: "hold" })] };
    const outcome = fc.assert(
      fc.property(loadArb, (load) => run(load, resolveTerm(term, registry)).ended === countAll(load)),
      { numRuns: 300, seed: seedOf("hybrid liveness"), endOnFailure: true },
    );
    await expect(outcome).rejects.toThrow(/^Property failed after \d+ tests/);
  });
});

describe("the liveness of the groups (R5)", () => {
  // The rule of the groups reads the generated loads, so the arbitrary of the loads does not change.
  it("makes nested groups and groups of the top level in the seeded loads", async () => {
    let nested = 0;
    let top = 0;
    const visit = (work: Work): void => {
      if (!work.serial && work.inside.length > 1 && gangOf(work)) nested += 1;
      work.inside.forEach(visit);
    };
    for (const load of await fc.sample(loadArb, { numRuns: 200, seed: seedOf("group loads") })) {
      load.arrivals.forEach((arrival) => visit(arrival.work));
      top += new Set([...topGroups(load).values()].map((each) => each.group)).size;
    }
    // The seed gives 80 nested groups and 22 groups of the top level in 200 loads.
    expect(nested).toBeGreaterThan(40);
    expect(top).toBeGreaterThan(10);
  });

  it.each([...POLICIES.keys()])("starts each group together and ends each job of each load with groups, under the policy %s", async (kind) => {
    const policy = resolvePolicy({ kind }, POLICIES);
    await fc.assert(
      fc.property(loadArb, (load) => {
        const result = run(load, policy, undefined, { mixed: true, gangs: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 60, seed: seedOf(`registered policy ${kind} with groups`) },
    );
  });

  it("starts each group together and finds no stuck job in the explain query, under the first, the last and the multiqueue policy", async () => {
    await fc.assert(
      fc.property(loadArb, fc.constantFrom(multiqueue(), FIRST, LAST), (load, policy) => {
        const result = run(load, policy, undefined, { gangs: true, explain: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 150, seed: seedOf("group liveness explain") },
    );
  });

  it("starts each group together under each generated hybrid", async () => {
    await fc.assert(
      fc.property(loadArb, termArb(2), (load, term) => {
        const result = run(load, resolveTerm(term), undefined, { mixed: true, gangs: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 150, seed: seedOf("group hybrid liveness") },
    );
  });

  it("fails without the group rule: the gate finds a tick that starts a strict part of a group", async () => {
    const outcome = fc.assert(
      fc.property(loadArb, (load) => run(load, FIRST, { safeOrder: true, groups: false }, { gangs: true }).problems.length === 0),
      { numRuns: 200, seed: seedOf("group liveness explain"), endOnFailure: true },
    );
    await expect(outcome).rejects.toThrow(/^Property failed after \d+ tests/);
  });
});

describe("the liveness of the loans, the reserves and the claims of a hold (R5, R15)", () => {
  /** The lease queue with the three rules of a broker: loans, reserves and a hold with no start that reads the claim. */
  const broker = (): ResolvedPolicy => resolvePolicy({ kind: "lease-queue", params: { openHold: "claim", loanMaxMs: 10 * TICK_MS, headWaitMs: TICK_MS, unitMs: TICK_MS } }, POLICIES);
  /** A policy that lends each time it can, so the loans do not wait for another rule. */
  const LENDER: ResolvedPolicy = { definition: { kind: "lender", params: [], next: (view) => {
    const lent = view.blocked?.find((job) => view.loans?.includes(job.id));
    if (lent === undefined) return view.ready[0] === undefined ? null : { job: view.ready[0].id };
    // The job borrows the most that the tick lets it borrow: its draw, up to the room to lend.
    const { draw } = startFacts(roomOf(capacityOf(view.resources), view.running.map((each) => each.job)), lent);
    return { job: lent.id, loan: Object.fromEntries(Object.entries(draw).map(([key, amount]) => [key, Math.min(amount, view.lendable?.[key] ?? 0)])) };
  } }, params: {} };

  it("makes loans of each end in the seeded loads", async () => {
    const ends = new Map<string, number>();
    let lent = 0;
    const policy = broker();
    for (const load of await fc.sample(loadArb, { numRuns: 200, seed: seedOf("broker loads") })) {
      const result = run(load, policy, undefined, { broker: true });
      lent += result.lent;
      for (const { end } of result.loanEnds) ends.set(end, (ends.get(end) ?? 0) + 1);
    }
    expect(lent).toBeGreaterThan(20);
    expect([...ends.keys()].sort()).toEqual(["early", "expired", "returned"]);
  });

  it.each([["the lease queue with the three rules", broker], ["a policy that lends each time", () => LENDER]])("keeps a safe order and ends each job of each load, under %s", async (_name, policyOf) => {
    const policy = policyOf();
    await fc.assert(
      fc.property(loadArb, (load) => {
        const result = run(load, policy, undefined, { broker: true, mixed: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
        // Each loan has at most one end. The run itself finds a second loan of a job, and a loan after its end.
        expect(result.loanEnds.length).toBeLessThanOrEqual(result.lent);
      }),
      { numRuns: 300, seed: seedOf("broker liveness") },
    );
  });

  it.each([...POLICIES.keys()])("ends each job of each load with reserves and groups, under the policy %s", async (kind) => {
    const policy = resolvePolicy({ kind }, POLICIES);
    await fc.assert(
      fc.property(loadArb, (load) => {
        const result = run(load, policy, undefined, { broker: true, mixed: true, gangs: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 60, seed: seedOf(`broker policy ${kind}`) },
    );
  });

  it("finds no stuck job in the explain query after each tick of a load with loans", async () => {
    await fc.assert(
      fc.property(loadArb, (load) => {
        const result = run(load, broker(), undefined, { broker: true, explain: true });
        expect(result.problems).toEqual([]);
        expect(result.ended).toBe(result.total);
      }),
      { numRuns: 60, seed: seedOf("broker explain") },
    );
  });

  it("fails without the safe-order rule: the gate finds a load with loans that deadlocks", async () => {
    const outcome = fc.assert(
      fc.property(loadArb, (load) => run(load, LENDER, { safeOrder: false }, { broker: true }).ended === countAll(load)),
      { numRuns: 300, seed: seedOf("broker liveness"), endOnFailure: true },
    );
    await expect(outcome).rejects.toThrow(/^Property failed after \d+ tests/);
  });
});

/** This function gives the count of all jobs of a load. */
function countAll(load: Load): number {
  return load.arrivals.reduce((sum, arrival) => sum + countOf(arrival.work), 0);
}
