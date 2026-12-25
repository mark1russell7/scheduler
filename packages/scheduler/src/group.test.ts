import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { explain } from "./explain.ts";
import { forwardProblems, forwardRun } from "./forward.ts";
import { emptyState, stateProblems, type Job, type QueueTree, type Resource, type RunningJob, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { policyRegistry, resolvePolicy, type PolicyDefinition, type PolicySpec } from "./policy.ts";
import { applyEvent, pickDifference, replay, type SchedulerEvent } from "./replay.ts";
import { TICK_RULES, tick, tickWith } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const TREE: QueueTree = { queues: [{ id: "a", share: 1 }, { id: "b", share: 1 }], spill: null };
const SLOTS = (capacity: number): readonly Resource[] => [{ id: "slot", capacity }];
const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "a", size: 1, needs: { slot: 1 }, deps: [], priority: 1, affinity: null, since: T - HOUR, ...extra });
const run = (item: Job, start: number = T - MINUTE): RunningJob => ({ job: item, start });
const state = (resources: readonly Resource[], extra: Partial<SchedulerState> = {}): SchedulerState => ({ ...emptyState(TREE, resources), ...extra });

/** A policy for tests: it takes the first job that can start. */
const FIRST: PolicyDefinition = { kind: "first", params: [], next: (view) => (view.ready[0] === undefined ? null : { job: view.ready[0].id }) };
/** A policy for tests: it takes the last job that can start, with one level of facts. */
const LAST: PolicyDefinition = {
  kind: "last",
  params: [],
  next: (view) => {
    const last = view.ready[view.ready.length - 1];
    return last === undefined ? null : { job: last.id, levels: [{ queue: last.queue, target: 1, load: view.running.length, aging: 0 }] };
  },
};
const REGISTRY = policyRegistry([FIRST, LAST, ...POLICIES.values()]);

/** This function gives the ids of the picks of one tick at the time `T`, after a check of the state. */
function started(before: SchedulerState, policy: PolicySpec = { kind: "first" }): string[] {
  expect(stateProblems(before)).toEqual([]);
  return tick(before, policy, T, REGISTRY).picks.map((pick) => pick.job);
}

describe("the checks of the groups (R5)", () => {
  it("finds a group in two queues, a group with two parents, a group that is not an id and a group that waits for itself", () => {
    const parent = job("p");
    const waiting = [
      job("x", { group: "g1" }),
      job("y", { group: "g1", queue: "b" }),
      job("c1", { group: "g2", parent: "p" }),
      job("c2", { group: "g2" }),
      job("blank", { group: " " }),
      job("s1", { group: "g3" }),
      job("s2", { group: "g3", deps: ["s1"] }),
    ];
    expect(stateProblems(state(SLOTS(8), { waiting, running: [run(parent)] }))).toEqual([
      "The job blank has a group that is not an id.",
      "The group g1 has jobs in the queues a, b. The jobs of a group are in one queue.",
      "The group g2 has jobs with different parents. The jobs of a group have one parent, or each job is of the top level.",
      "The group g3 and the job s1 wait for each other.",
    ]);
  });

  it("finds a group that waits for itself through a parent and a nested job", () => {
    // The group waits for the end of p, p waits for the end of its nested job x, and x waits for the end of n.
    const waiting = [job("m", { group: "g", deps: ["p"] }), job("n", { group: "g" }), job("x", { parent: "p", deps: ["n"] })];
    expect(stateProblems(state(SLOTS(8), { waiting, running: [run(job("p"))] }))).toEqual(["The group g and the jobs n, p, x wait for each other."]);
  });

  it("finds no problem in a group with running jobs and waiting jobs, and in a nested group with one parent", () => {
    // After a requeue, a part of a group waits again while the rest of the group runs.
    const running = [run(job("p", { claim: { slot: 3 } })), run(job("r1", { group: "g" }))];
    const waiting = [job("r2", { group: "g" }), job("c1", { group: "n", parent: "p" }), job("c2", { group: "n", parent: "p" }), job("after", { deps: ["r1"], group: "h" }), job("other", { group: "h" })];
    expect(stateProblems(state(SLOTS(8), { waiting, running }))).toEqual([]);
  });

  it("refuses the submit of a job that makes a group wait for itself, also the submit of a job with no group", () => {
    const base = state(SLOTS(8), { waiting: [job("m", { group: "g", deps: ["p"] }), job("n", { group: "g" })], running: [run(job("p"))] });
    expect(stateProblems(base)).toEqual([]);
    expect(() => applyEvent(base, { type: "submit", at: T, job: job("x", { parent: "p", deps: ["n"] }) })).toThrow(
      new RangeError("The group g and the jobs n, p, x wait for each other."),
    );
    expect(() => applyEvent(base, { type: "submit", at: T, job: job("o", { group: "g", deps: ["n"] }) })).toThrow(new RangeError("The group g and the job n wait for each other."));
    expect(() => applyEvent(base, { type: "submit", at: T, job: job("q", { group: "g", queue: "b" }) })).toThrow(
      new RangeError("The group g has jobs in the queues a, b. The jobs of a group are in one queue."),
    );
    // A good submit of a job of the group, and of a job alone, gives a good state.
    const next = applyEvent(applyEvent(base, { type: "submit", at: T, job: job("o", { group: "g" }) }), { type: "submit", at: T, job: job("z", { deps: ["n"] }) });
    expect(stateProblems(next)).toEqual([]);
  });
});

describe("the requeue of a job of a group", () => {
  it("refuses a requeue that makes the group wait for the end of the stopped job", () => {
    // The job m waits for the end of n, and n runs inside r. While r runs, n can start and end.
    const before = state(SLOTS(8), { running: [run(job("r", { group: "g" }))], waiting: [job("n", { parent: "r" }), job("m", { group: "g", deps: ["n"] })] });
    expect(stateProblems(before)).toEqual([]);
    // After a requeue, r starts only together with m, and m waits for the end of n inside r.
    expect(() => applyEvent(before, { type: "requeue", at: T, job: "r" })).toThrow(new RangeError("The group g and the jobs n, r wait for each other."));
    const free = { ...before, waiting: [job("n", { parent: "r" }), job("m", { group: "g" })] };
    expect(stateProblems(applyEvent(free, { type: "requeue", at: T, job: "r" }))).toEqual([]);
  });
});

describe("the start of a group (R5)", () => {
  it("starts each waiting job of a group in one tick, or no job of the group", () => {
    const group = [job("a", { group: "g" }), job("b", { group: "g" })];
    expect(started(state(SLOTS(4), { waiting: [...group, job("c")] }))).toEqual(["a", "b", "c"]);
    // The draw of the group is 4, and 3 slots are free. So no job of the group starts, and the job alone starts.
    const wide = group.map((each) => ({ ...each, needs: { slot: 2 } }));
    expect(started(state(SLOTS(3), { waiting: [...wide, job("c")] }))).toEqual(["c"]);
    // The job b waits for the end of the job r. So the job a waits too.
    const waits = [group[0] as Job, { ...(group[1] as Job), deps: ["r"] }, job("c")];
    expect(started(state(SLOTS(4), { waiting: waits, running: [run(job("r"))] }))).toEqual(["c"]);
  });

  it("starts the group when the policy picks any one job of it, with the chosen job first and the levels of the choice", () => {
    const before = state(SLOTS(4), { waiting: [job("a", { group: "g" }), job("b", { group: "g" }), job("c", { group: "g" })] });
    const picks = tick(before, { kind: "last" }, T, REGISTRY).picks;
    expect(picks.map((pick) => pick.job)).toEqual(["c", "a", "b"]);
    const levels = [{ queue: "a", target: 1, load: 0, aging: 0 }];
    expect(picks.map((pick) => [pick.tick, pick.at, pick.levels])).toEqual([0, 1, 2].map(() => [0, T, levels]));
  });

  it("starts a nested group only while its parent runs", () => {
    const parent = job("p", { claim: { slot: 3 } });
    const children = [job("c1", { group: "n", parent: "p" }), job("c2", { group: "n", parent: "p" })];
    expect(started(state(SLOTS(4), { waiting: children, running: [run(parent)] }))).toEqual(["c1", "c2"]);
    // The parent starts first in the tick, and then the group starts inside it.
    expect(started(state(SLOTS(4), { waiting: [parent, ...children] }))).toEqual(["p", "c1", "c2"]);
    // The parent waits for the end of r. So no job of the group starts.
    expect(started(state(SLOTS(4), { waiting: [{ ...parent, deps: ["r"] }, ...children], running: [run(job("r"))] }))).toEqual([]);
  });

  it("does not start a group whose claims together are above the capacity, and the explain query tells the reason", () => {
    const waiting = [job("a", { group: "g", claim: { slot: 3 } }), job("b", { group: "g", claim: { slot: 3 } })];
    const before = state(SLOTS(4), { waiting });
    expect(started(before)).toEqual([]);
    const explained = explain(before, T);
    expect(explained.waits.map((wait) => wait.reasons)).toEqual([0, 1].map(() => [{ kind: "capacity", resource: "slot", claim: 6, capacity: 4 }]));
    expect(explained.stuck).toEqual(["a", "b"]);
  });

  it("starts no part of a group when the group has more jobs than the limit of the tick", () => {
    const before = state(SLOTS(4), { waiting: [job("a", { group: "g" }), job("b", { group: "g" }), job("c")] });
    const first = resolvePolicy({ kind: "first" }, REGISTRY);
    expect(tickWith(before, first, T, TICK_RULES, { limit: 1 }).picks).toEqual([]);
    expect(tickWith(before, first, T, TICK_RULES, { limit: 2 }).picks.map((pick) => pick.job)).toEqual(["a", "b"]);
  });

  it("holds the room of the claims of the whole group for the reservation, and the group does not hold itself back", () => {
    const group = [job("a", { group: "g", needs: { slot: 2 }, since: T - 3 * HOUR }), job("b", { group: "g", needs: { slot: 2 }, since: T - 3 * HOUR })];
    const before = state(SLOTS(4), { waiting: [...group, job("c", { since: T - HOUR })], running: [run(job("r", { needs: { slot: 2 } }))], reservation: { afterMs: 0 } });
    // The group waits for the room of r. The reservation holds 4 slots, so the job c does not take the 2 free slots.
    expect(started(before)).toEqual([]);
    const explained = explain(before, T);
    expect(explained.reservation).toBe("a");
    expect(explained.waits.find((wait) => wait.job === "c")?.reasons).toEqual([{ kind: "reservation", job: "a" }]);
    // The job b does not wait for the reservation of its own group. Else the graph of the waits has the false cycle a, b.
    expect(explained.waits.find((wait) => wait.job === "b")?.reasons.some((reason) => reason.kind === "reservation")).toBe(false);
    expect(explained.cycles).toEqual([]);
    const ended = applyEvent(before, { type: "end", at: T, job: "r" });
    expect(started(ended)).toEqual(["a", "b"]);
  });

  it("frees each job of a group from the hold when a running job waits for one job of the group", () => {
    // The nested job n waits for the end of a. So a and b start, though the reservation of the big job holds the room.
    const parent = job("p", { needs: { mem: 1 }, claim: { mem: 2 } });
    const waiting = [
      job("big", { needs: { mem: 10 }, since: T - 3 * HOUR }),
      job("n", { parent: "p", needs: { mem: 1 }, deps: ["a"] }),
      job("a", { group: "g", needs: { mem: 1 } }),
      job("b", { group: "g", needs: { mem: 1 } }),
    ];
    const before = state([{ id: "mem", capacity: 10 }], { waiting, running: [run(parent)], reservation: { afterMs: 0 } });
    expect(started(before)).toEqual(["a", "b"]);
    expect(explain(before, T).stuck).toEqual([]);
  });
});

describe("the explain query and the records of a group (R5)", () => {
  it("gives the group reason to a job that waits only for another job of its group", () => {
    const before = state(SLOTS(4), { waiting: [job("a", { group: "g", deps: ["r"] }), job("b", { group: "g" })], running: [run(job("r"))] });
    const explained = explain(before, T, { policy: { kind: "first" }, registry: REGISTRY });
    expect(explained.waits).toEqual([
      { job: "a", reasons: [{ kind: "dependency", job: "r" }] },
      { job: "b", reasons: [{ kind: "group", group: "g", jobs: ["a"] }] },
    ]);
    expect(explained.edges).toContainEqual({ from: "b", to: "a", kind: "group" });
    expect(explained.cycles).toEqual([]);
    expect(explained.starts).toEqual([]);
  });

  it("gives one pick for each started job of a group in a replay, and the replay gives the same history again", () => {
    const events: SchedulerEvent[] = [
      { type: "submit", at: T, job: job("a", { group: "g" }) },
      { type: "submit", at: T, job: job("b", { group: "g", queue: "a" }) },
      { type: "submit", at: T, job: job("c", { queue: "b" }) },
      { type: "tick", at: T + MINUTE },
    ];
    const policy: PolicySpec = { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: HOUR } };
    const result = replay(state(SLOTS(3)), policy, events);
    expect(result.picks.map((pick) => pick.job).sort()).toEqual(["a", "b", "c"]);
    const [first, second] = result.picks.filter((pick) => pick.queue === "a");
    expect(second?.levels).toEqual(first?.levels);
    expect(pickDifference(result.picks, replay(state(SLOTS(3)), policy, events).picks)).toBeNull();
  });

  it("refuses a group in a forward run with lanes, and starts the group together in a run with no lanes", () => {
    const waiting = [job("a", { group: "g", size: 2 }), job("b", { group: "g", size: 1 })];
    const lanes = { resource: "slot", lanes: [{ id: "L1" }, { id: "L2" }] };
    const input = { state: state(SLOTS(2), { waiting }), policy: { kind: "fifo" }, start: T, horizonMs: 24 * HOUR, unitMs: HOUR };
    expect(forwardProblems({ ...input, lanes })).toEqual([
      "The job a is in the group g. A run with lanes picks one job for each lane, so it does not take groups.",
      "The job b is in the group g. A run with lanes picks one job for each lane, so it does not take groups.",
    ]);
    expect(forwardRun(input).picks.map((pick) => [pick.job, (pick.start - T) / HOUR, (pick.end - T) / HOUR])).toEqual([["a", 0, 2], ["b", 0, 1]]);
  });
});

/** The arbitrary of the states of one tick with groups: jobs of the top level, some with a dependency on a running job. */
const groupStateArb: fc.Arbitrary<SchedulerState> = fc
  .record({
    slots: fc.integer({ min: 1, max: 6 }),
    running: fc.integer({ min: 0, max: 2 }),
    waiting: fc.array(
      fc.record({ slot: fc.integer({ min: 0, max: 3 }), group: fc.constantFrom(undefined, "g0", "g1", "g2"), dep: fc.boolean(), waitMinutes: fc.integer({ min: 0, max: 600 }) }),
      { minLength: 1, maxLength: 8 },
    ),
    reservation: fc.boolean(),
  })
  .map(({ slots, running, waiting, reservation }) => {
    const runs = Array.from({ length: Math.min(running, slots) }, (_, index) => run(job(`r${index}`)));
    const jobs = waiting.map((each, index) =>
      job(`w${index}`, { needs: { slot: each.slot }, since: T - each.waitMinutes * MINUTE, deps: each.dep && runs.length > 0 ? ["r0"] : [], ...(each.group === undefined ? {} : { group: each.group }) }),
    );
    return state(SLOTS(slots), { waiting: jobs, running: runs, ...(reservation ? { reservation: { afterMs: HOUR } } : {}) });
  });

describe("the all or nothing start of a group (R5)", () => {
  it("starts no strict part of a group in any tick, under each policy of the package", () => {
    let whole = 0;
    let none = 0;
    fc.assert(
      fc.property(groupStateArb, fc.constantFrom(...POLICIES.keys()), (before, kind) => {
        expect(stateProblems(before)).toEqual([]);
        const ids = new Set(tick(before, { kind }, T).picks.map((pick) => pick.job));
        const groups = new Map<string, string[]>();
        for (const each of before.waiting) if (each.group !== undefined) groups.set(each.group, [...(groups.get(each.group) ?? []), each.id]);
        for (const [group, members] of groups) {
          const count = members.filter((id) => ids.has(id)).length;
          expect(count === 0 || count === members.length, `${kind}: ${count} of the ${members.length} jobs of the group ${group} started.`).toBe(true);
          if (members.length > 1 && count === members.length) whole += 1;
          if (members.length > 1 && count === 0) none += 1;
        }
      }),
      { numRuns: 600, seed: seedOf("group all or nothing") },
    );
    // The seeded set has groups that start and groups that wait, so the gate examines the two cases.
    expect(whole).toBeGreaterThan(50);
    expect(none).toBeGreaterThan(50);
  });
});
