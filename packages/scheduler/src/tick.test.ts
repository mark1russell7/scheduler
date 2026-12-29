import { random, seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { deepFreeze, initialArb, intentsArb, scenarioOf } from "../test/support.ts";
import { MULTIQUEUE_POLICY } from "./multiqueue/policy.ts";
import { emptyState, queuePaths, stateProblems, type Job, type QueueTree, type Resource, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { policyRegistry, resolvePolicy, type PolicyDefinition, type PolicySpec, type PolicyView } from "./policy.ts";
import { openJobs, readyJobs, startGate, tick, tickWith } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const FLAT: QueueTree = { queues: [{ id: "a", share: 1 }, { id: "b", share: 1 }], spill: null };
const SLOTS = (capacity: number): readonly Resource[] => [{ id: "slot", capacity }];
const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "a", size: 1, needs: { slot: 1 }, deps: [], priority: 2, affinity: null, since: T - HOUR, ...extra });
const state = (tree: QueueTree, resources: readonly Resource[], extra: Partial<SchedulerState> = {}): SchedulerState => ({ ...emptyState(tree, resources), ...extra });

/** The multiqueue policy with no aging, so that the shares alone decide. */
const SHARES: PolicySpec = { kind: "multiqueue", params: { agingMs: 0 } };

/** A policy for tests: it takes the first job that can start. It keeps each view that it gets. */
function firstPolicy(views: PolicyView[] = []): PolicyDefinition {
  return {
    kind: "first",
    params: [],
    next: (view) => {
      views.push(view);
      return view.ready[0] === undefined ? null : { job: view.ready[0].id };
    },
  };
}

/** A policy for tests: it draws one of the jobs that can start, from the seed of the view. */
const DRAW: PolicyDefinition = { kind: "draw", params: [], next: (view) => ({ job: random(view.seed).pick(view.ready).id }) };
const TEST_POLICIES = policyRegistry([firstPolicy(), DRAW, ...POLICIES.values()]);

/** This function gives the amount of a resource that the running jobs of a state hold. */
function held(state: SchedulerState, resource: string): number {
  return state.running.reduce((sum, run) => sum + (run.job.needs[resource] ?? 0), 0);
}

/** This function tells if the needs of a job fit in the free amounts of a state. */
function fits(state: SchedulerState, item: Job): boolean {
  const capacity = new Map(state.resources.map((resource) => [resource.id, resource.capacity]));
  return Object.entries(item.needs).every(([key, amount]) => amount <= 0 || held(state, key) + amount <= (capacity.get(key) ?? 0));
}

describe("the tick", () => {
  it("starts the jobs that fit, in the order of the policy, and gives the state after them", () => {
    const before = state(FLAT, SLOTS(3), { waiting: [job("a0"), job("a1"), job("a2"), job("b0", { queue: "b" }), job("b1", { queue: "b" })] });
    const { picks, state: after } = tick(before, SHARES, T);
    expect(picks).toEqual([
      { tick: 0, at: T, job: "a0", queue: "a", levels: [{ queue: "a", target: 0.5, load: 0, aging: 0 }] },
      { tick: 0, at: T, job: "b0", queue: "b", levels: [{ queue: "b", target: 1, load: 0, aging: 0 }] },
      { tick: 0, at: T, job: "a1", queue: "a", levels: [{ queue: "a", target: 1.5, load: 1, aging: 0 }] },
    ]);
    expect(after.waiting.map((item) => item.id)).toEqual(["a2", "b1"]);
    expect(after.running).toEqual([
      { job: before.waiting[0], start: T },
      { job: before.waiting[3], start: T },
      { job: before.waiting[1], start: T },
    ]);
    expect(after.ticks).toBe(1);
    expect(after.ended).toBe(before.ended);
    expect(stateProblems(after)).toEqual([]);
    // The next tick has the next number, and no slot is free.
    expect(tick(after, SHARES, T + MINUTE)).toEqual({ picks: [], state: { ...after, ticks: 2 } });
  });

  it("holds a job until each of its dependencies is complete", () => {
    const waiting = [job("late", { deps: ["first", "second"], since: T - 9 * HOUR }), job("first"), job("second")];
    const start = tick(state(FLAT, SLOTS(4), { waiting }), SHARES, T);
    expect(start.picks.map((pick) => pick.job)).toEqual(["first", "second"]);
    const [first, second] = start.state.running;
    // One dependency is complete, and one run stopped and waits again: the job does not start.
    const half: SchedulerState = {
      ...start.state,
      running: [],
      waiting: [...start.state.waiting, job("second", { since: T + 2 * MINUTE })],
      ended: [
        { id: "first", queue: "a", start: first?.start ?? 0, end: T + MINUTE, done: true },
        { id: "second", queue: "a", start: second?.start ?? 0, end: T + 2 * MINUTE, done: false },
      ],
    };
    expect(readyJobs(half).map((item) => item.id)).toEqual(["second"]);
    const again = tick(half, SHARES, T + 3 * MINUTE);
    expect(again.picks.map((pick) => pick.job)).toEqual(["second"]);
    const done: SchedulerState = { ...again.state, running: [], ended: [...again.state.ended, { id: "second", queue: "a", start: T + 3 * MINUTE, end: T + 5 * MINUTE, done: true }] };
    expect(tick(done, SHARES, T + 6 * MINUTE).picks.map((pick) => pick.job)).toEqual(["late"]);
  });

  it("counts the wait of a job from the end of its last dependency", () => {
    const waiting = [job("late", { deps: ["x", "y"], since: T - 9 * HOUR }), job("free", { since: T - 8 * HOUR }), job("old", { deps: ["x"], since: T + 9 * HOUR })];
    const ended = [
      { id: "x", queue: "a", start: T - 3 * HOUR, end: T - 2 * HOUR, done: true },
      { id: "y", queue: "a", start: T - 3 * HOUR, end: T - HOUR, done: true },
    ];
    const before = state(FLAT, SLOTS(1), { waiting, ended });
    expect(readyJobs(before)).toEqual([{ ...waiting[0], since: T - HOUR }, waiting[1], waiting[2]]);
    // The job with no dependency waits longer, so it goes first. The state keeps the job as the caller gave it.
    expect(tick(before, SHARES, T).picks.map((pick) => pick.job)).toEqual(["free"]);
    const views: PolicyView[] = [];
    const after = tick(before, { kind: "first" }, T, policyRegistry([firstPolicy(views)]));
    expect(views[0]?.ready[0]?.since).toBe(T - HOUR);
    expect(after.state.running[0]?.job).toBe(waiting[0]);
  });

  it("starts a job only when its needs fit in the free amount of each resource", () => {
    const resources = [{ id: "cpu", capacity: 4 }, { id: "mem", capacity: 100 }];
    const waiting = [
      job("one", { needs: { cpu: 2, mem: 60 } }),
      job("two", { needs: { cpu: 2, mem: 60 } }),
      job("small", { needs: { cpu: 1, mem: 10 } }),
      job("ghost", { needs: { gpu: 1 } }),
      job("none", { needs: { gpu: 0, mem: 0 } }),
      job("exact", { needs: { cpu: 1, mem: 30 } }),
    ];
    const views: PolicyView[] = [];
    const { picks, state: after } = tick(state(FLAT, resources, { waiting }), { kind: "first" }, T, policyRegistry([firstPolicy(views)]));
    // The job two does not fit after the job one. A need of an unknown resource never fits, and a need of 0 fits always.
    expect(picks.map((pick) => pick.job)).toEqual(["one", "small", "none", "exact"]);
    expect(picks.every((pick) => pick.levels.length === 0)).toBe(true);
    expect(after.waiting.map((item) => item.id)).toEqual(["two", "ghost"]);
    expect(views.map((view) => view.free)).toEqual([
      { cpu: 4, mem: 100 },
      { cpu: 2, mem: 40 },
      { cpu: 1, mem: 30 },
      { cpu: 1, mem: 30 },
    ]);
    expect(views.map((view) => view.ready.map((item) => item.id))).toEqual([["one", "two", "small", "none", "exact"], ["small", "none", "exact"], ["none", "exact"], ["exact"]]);
    expect(views.map((view) => view.running.length)).toEqual([0, 1, 2, 3]);
  });

  it("does not start a job when a resource has less capacity than the running jobs hold", () => {
    const running = [{ job: job("r0"), start: T - HOUR }, { job: job("r1"), start: T - HOUR }];
    const views: PolicyView[] = [];
    const before = state(FLAT, [{ id: "slot", capacity: 1 }, { id: "disk", capacity: 5 }], { waiting: [job("w"), job("disk", { needs: { disk: 5 } })], running });
    const result = tick(before, { kind: "first" }, T, policyRegistry([firstPolicy(views)]));
    expect(result.picks.map((pick) => pick.job)).toEqual(["disk"]);
    // The free amount is not below 0.
    expect(views[0]?.free).toEqual({ slot: 0, disk: 5 });
  });

  it("applies the shares on each level of a tree, and gives the facts of each level", () => {
    const tree: QueueTree = {
      queues: [
        { id: "g", share: 1, queues: [{ id: "g.x", share: 3 }, { id: "g.y", share: 1 }] },
        { id: "b", share: 1 },
      ],
      spill: null,
    };
    const waiting = ["g.x", "g.y", "b"].flatMap((queue) => Array.from({ length: 4 }, (_, i) => job(`${queue}/${i}`, { queue })));
    const { picks } = tick(state(tree, SLOTS(8), { waiting }), SHARES, T);
    const level = (queue: string, target: number, load: number) => ({ queue, target, load, aging: 0 });
    expect(picks.map((pick) => [pick.job, pick.levels])).toEqual([
      ["g.x/0", [level("g", 0.5, 0), level("g.x", 0.75, 0)]],
      ["b/0", [level("b", 1, 0)]],
      ["g.x/1", [level("g", 1.5, 1), level("g.x", 1.5, 1)]],
      ["b/1", [level("b", 2, 1)]],
      ["g.y/0", [level("g", 2.5, 2), level("g.y", 0.75, 0)]],
      ["b/2", [level("b", 3, 2)]],
      ["g.x/2", [level("g", 3.5, 3), level("g.x", 3, 2)]],
      ["b/3", [level("b", 4, 3)]],
    ]);
    expect(picks.map((pick) => pick.queue)).toEqual(["g.x", "b", "g.x", "b", "g.y", "b", "g.x", "b"]);
  });

  it("gives the unused share of a child queue to the spill queue of its level", () => {
    const tree: QueueTree = {
      queues: [{ id: "g", share: 1, queues: [{ id: "g.x", share: 1 }, { id: "g.idle", share: 1 }, { id: "g.y", share: 1 }], spill: "g.y" }],
      spill: null,
    };
    const waiting = ["g.x", "g.y"].flatMap((queue) => Array.from({ length: 6 }, (_, i) => job(`${queue}/${i}`, { queue })));
    const { picks } = tick(state(tree, SLOTS(6), { waiting }), SHARES, T);
    // The queue g.idle has no job: its share goes to the queue g.y, which gets two of each three picks.
    expect(picks.filter((pick) => pick.queue === "g.y")).toHaveLength(4);
    expect(picks.filter((pick) => pick.queue === "g.x")).toHaveLength(2);
  });

  it("counts a run in the load of its queue while its end is in the window of the service", () => {
    const waiting = [job("a/1"), job("b/1", { queue: "b" })];
    const policy: PolicySpec = { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: HOUR } };
    const ended = (end: number) => [{ id: "a/0", queue: "a", start: end - MINUTE, end, done: true }];
    // The run of the queue a ended in the window, so the one free slot goes to the queue b.
    expect(tick(state(FLAT, SLOTS(1), { waiting, ended: ended(T - HOUR + 1) }), policy, T).picks).toEqual([
      { tick: 0, at: T, job: "b/1", queue: "b", levels: [{ queue: "b", target: 1, load: 0, aging: 0 }] },
    ]);
    // The run ended one window before the tick: it is not in the window, and the tie goes to the first queue.
    expect(tick(state(FLAT, SLOTS(1), { waiting, ended: ended(T - HOUR) }), policy, T).picks.map((pick) => pick.job)).toEqual(["a/1"]);
    // A run that stopped counts as a run that is complete.
    const stopped = [{ id: "a/0", queue: "a", start: T - 2 * MINUTE, end: T - MINUTE, done: false }];
    expect(tick(state(FLAT, SLOTS(1), { waiting, ended: stopped }), policy, T).picks.map((pick) => pick.job)).toEqual(["b/1"]);
  });

  it("applies the aging, the overdue rule and the warm keys of the policy", () => {
    const waiting = [job("a/1", { since: T }), job("b/1", { queue: "b", since: T - 12 * HOUR })];
    const running = [{ job: job("b/0", { queue: "b" }), start: T - HOUR }];
    const before = state(FLAT, SLOTS(2), { waiting, running });
    // The queue b has one running job more. A wait of a half aging period does not give it the pick.
    expect(tick(before, { kind: "multiqueue", params: { agingMs: 24 * HOUR } }, T).picks.map((pick) => pick.job)).toEqual(["a/1"]);
    expect(tick(before, { kind: "multiqueue", params: { agingMs: 6 * HOUR } }, T).picks[0]).toMatchObject({ job: "b/1", levels: [{ queue: "b", aging: 1 }] });
    const overdue: PolicySpec = { kind: "multiqueue", params: { agingMs: 0, overdue: true, overdueAfterMs: 6 * HOUR, overdueMaxPriority: 2 } };
    expect(tick(before, overdue, T).picks.map((pick) => pick.job)).toEqual(["b/1"]);
    expect(tick(before, { kind: "multiqueue", params: { agingMs: 0, overdue: true, overdueAfterMs: 6 * HOUR, overdueMaxPriority: 1 } }, T).picks.map((pick) => pick.job)).toEqual(["a/1"]);
    const keys = [job("cold", { affinity: "key/one" }), job("warm", { affinity: "key/two" })];
    expect(tick(state(FLAT, SLOTS(1), { waiting: keys, warm: ["key/two"] }), SHARES, T).picks.map((pick) => pick.job)).toEqual(["warm"]);
    expect(tick(state(FLAT, SLOTS(1), { waiting: keys }), SHARES, T).picks.map((pick) => pick.job)).toEqual(["cold"]);
  });

  it("gives the pick to an urgent job before an overdue first job of a worse priority of another queue, also over the shares", () => {
    // The queue a has two running jobs, and the queue b has none. Thus the shares favour the queue b.
    const running = [{ job: job("a/0"), start: T - HOUR }, { job: job("a/1"), start: T - HOUR }];
    const waiting = [job("a/urgent", { priority: 0, since: T }), job("b/late", { queue: "b", priority: 1, since: T - 48 * HOUR })];
    const before = state(FLAT, SLOTS(3), { waiting, running });
    const picks = (params: Record<string, number | boolean>): string[] => tick(before, { kind: "multiqueue", params }, T).picks.map((pick) => pick.job);
    const overdue = { agingMs: 0, overdue: true, overdueAfterMs: 24 * HOUR, overdueMaxPriority: 1 };
    // Without the urgent tier, the overdue b/late gets the one free slot.
    expect(picks(overdue)).toEqual(["b/late"]);
    expect(picks({ agingMs: 0 })).toEqual(["b/late"]);
    // With the priority 0 urgent, a/urgent gets the free slot before b/late, also over the shares.
    expect(tick(before, { kind: "multiqueue", params: { ...overdue, urgent: true, urgentMaxPriority: 0 } }, T).picks).toMatchObject([
      { job: "a/urgent", levels: [{ queue: "a", load: 2 }] },
    ]);
    expect(picks({ agingMs: 0, urgent: true, urgentMaxPriority: 0 })).toEqual(["a/urgent"]);
    // With the priorities 0 and 1 urgent, the best priority goes first.
    expect(picks({ ...overdue, urgent: true, urgentMaxPriority: 1 })).toEqual(["a/urgent"]);
    // With two free slots, b/late gets the second slot.
    expect(tick(state(FLAT, SLOTS(4), { waiting, running }), { kind: "multiqueue", params: { ...overdue, urgent: true } }, T).picks.map((pick) => pick.job)).toEqual([
      "a/urgent",
      "b/late",
    ]);
  });

  it("leaves a job of an unknown queue in the state, because the multiqueue policy does not see it", () => {
    const before = state(FLAT, SLOTS(3), { waiting: [job("lost", { queue: "nowhere" }), job("a/1")] });
    const { picks, state: after } = tick(before, SHARES, T);
    expect(picks.map((pick) => pick.job)).toEqual(["a/1"]);
    expect(after.waiting.map((item) => item.id)).toEqual(["lost"]);
  });

  it("gives a policy that draws a seed for each pick, so the same state gives the same draws", () => {
    const waiting = Array.from({ length: 12 }, (_, i) => job(`j${i}`));
    const before = state(FLAT, SLOTS(6), { waiting, seed: 11 });
    const first = tick(before, { kind: "draw" }, T, TEST_POLICIES);
    expect(first.picks).toHaveLength(6);
    expect(tick(before, { kind: "draw" }, T, TEST_POLICIES)).toEqual(first);
    // Another seed of the state, and another number of the tick, give other draws.
    const orders = new Set([first, tick({ ...before, seed: 12 }, { kind: "draw" }, T, TEST_POLICIES), tick({ ...before, ticks: 1 }, { kind: "draw" }, T, TEST_POLICIES)].map((result) => result.picks.map((pick) => pick.job).join(" ")));
    expect(orders.size).toBe(3);
    const views: PolicyView[] = [];
    tick(before, { kind: "first" }, T, policyRegistry([firstPolicy(views)]));
    expect(new Set(views.map((view) => view.seed)).size).toBe(6);
    // The time of the tick is not a part of the seed.
    const later: PolicyView[] = [];
    tick(before, { kind: "first" }, T + HOUR, policyRegistry([firstPolicy(later)]));
    expect(later.map((view) => view.seed)).toEqual(views.map((view) => view.seed));
  });

  it("starts no job before the end of its dependency, also when the record of the end is in the state", () => {
    const ended = [{ id: "dep", queue: "a", start: T, end: T + 100, done: true }];
    const before = state(FLAT, SLOTS(2), { waiting: [job("b/1", { queue: "b", deps: ["dep"] })], ended });
    expect(readyJobs(before, T + 50)).toEqual([]);
    expect(tick(before, SHARES, T + 50).picks).toEqual([]);
    expect(tick(before, SHARES, T + 100).picks.map((pick) => pick.job)).toEqual(["b/1"]);
    // With no time, each complete record counts.
    expect(readyJobs(before).map((item) => item.id)).toEqual(["b/1"]);
  });

  it("frees no capacity for a negative need", () => {
    const before = state(FLAT, SLOTS(1), { waiting: [job("neg", { needs: { slot: -5 } }), job("a/1"), job("a/2"), job("a/3")] });
    expect(tick(before, { kind: "first" }, T, policyRegistry([firstPolicy()])).picks.map((pick) => pick.job)).toEqual(["neg", "a/1"]);
  });

  it("stops when the policy gives no job", () => {
    const stop: PolicyDefinition = { kind: "stop", params: [], next: () => null };
    const before = state(FLAT, SLOTS(3), { waiting: [job("a/1")] });
    expect(tick(before, { kind: "stop" }, T, policyRegistry([stop]))).toEqual({ picks: [], state: { ...before, ticks: 1 } });
  });

  it("refuses a choice of the policy that cannot start now", () => {
    const choose = (id: string): PolicyDefinition => ({ kind: "fixed", params: [], next: () => ({ job: id }) });
    const before = state(FLAT, SLOTS(1), { waiting: [job("a/1"), job("held", { deps: ["a/1"] }), job("large", { needs: { slot: 2 } })], running: [] });
    expect(() => tick(before, { kind: "fixed" }, T, policyRegistry([choose("nobody")]))).toThrow(new RangeError("The policy fixed chose the job nobody, which cannot start now."));
    expect(() => tick(before, { kind: "fixed" }, T, policyRegistry([choose("held")]))).toThrow(new RangeError("The policy fixed chose the job held, which cannot start now."));
    expect(() => tick(before, { kind: "fixed" }, T, policyRegistry([choose("large")]))).toThrow(RangeError);
    // The policy chooses the same job two times: the second choice cannot start.
    const two = state(FLAT, SLOTS(2), { waiting: [job("a/1"), job("a/2")] });
    expect(() => tick(two, { kind: "fixed" }, T, policyRegistry([choose("a/1")]))).toThrow(new RangeError("The policy fixed chose the job a/1, which cannot start now."));
  });

  it("refuses a time that is not finite, and a policy that is not good", () => {
    const before = state(FLAT, SLOTS(1), { waiting: [job("a/1")] });
    expect(() => tick(before, SHARES, Number.NaN)).toThrow(new RangeError("The time of a tick is a finite number."));
    expect(() => tick(before, SHARES, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => tick(before, { kind: "other" }, T)).toThrow(new RangeError("The policy kind other is not in the registry."));
    expect(() => tick(before, { kind: "multiqueue", params: { agingMs: -1 } }, T)).toThrow(RangeError);
  });
});

describe("the laws of the tick", () => {
  const policies: readonly PolicySpec[] = [
    { kind: "multiqueue" },
    { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: 30 * MINUTE } },
    { kind: "multiqueue", params: { agingMs: 2 * HOUR, overdue: true, overdueAfterMs: 20 * HOUR, overdueMaxPriority: 1 } },
    { kind: "multiqueue", params: { agingMs: 2 * HOUR, overdue: true, overdueAfterMs: 20 * HOUR, overdueMaxPriority: 2, urgent: true, urgentMaxPriority: 0 } },
    { kind: "draw" },
    // Each other policy of the registry of the package, with its defaults.
    ...[...POLICIES.keys()].filter((kind) => kind !== "multiqueue").map((kind): PolicySpec => ({ kind })),
  ];
  const policyArb = fc.constantFrom(...policies);

  it("never starts a job that takes a resource above its capacity", async () => {
    await fc.assert(
      fc.property(initialArb, policyArb, intentsArb, (initial, policy, intents) => {
        for (const step of scenarioOf(initial, policy, intents, TEST_POLICIES).steps) {
          if (step.event.type !== "tick") continue;
          for (const resource of step.state.resources) {
            const after = held(step.state, resource.id);
            // An event can lower a capacity below the amount that the running jobs hold. A tick does not add to such an amount.
            if (after > held(step.before, resource.id)) expect(after).toBeLessThanOrEqual(resource.capacity);
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it("is a function of its inputs: the same state, policy and time give the same result, and the inputs do not change", async () => {
    await fc.assert(
      fc.property(initialArb, policyArb, intentsArb, (initial, policy, intents) => {
        for (const step of scenarioOf(initial, policy, intents, TEST_POLICIES).steps) {
          if (step.event.type !== "tick") continue;
          const text = JSON.stringify(step.before);
          // A frozen state: a tick that changes its input throws.
          const frozen = tick(deepFreeze(JSON.parse(text) as SchedulerState), deepFreeze({ ...policy }), step.event.at, TEST_POLICIES);
          expect(frozen.picks).toEqual(step.picks);
          expect(frozen.state).toEqual(step.state);
          expect(JSON.stringify(step.before)).toBe(text);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("moves each pick from the jobs that wait to the jobs that run, and changes no other job", async () => {
    await fc.assert(
      fc.property(initialArb, policyArb, intentsArb, (initial, policy, intents) => {
        for (const step of scenarioOf(initial, policy, intents, TEST_POLICIES).steps) {
          if (step.event.type !== "tick") continue;
          const { before, state: after, picks } = step;
          const started = picks.map((pick) => pick.job);
          expect(new Set(started).size).toBe(started.length);
          expect(after.waiting).toEqual(before.waiting.filter((item) => !started.includes(item.id)));
          expect(after.running).toEqual([...before.running, ...started.map((id) => ({ job: before.waiting.find((item) => item.id === id), start: step.event.at }))]);
          expect(after.ended).toBe(before.ended);
          expect(after.ticks).toBe(before.ticks + 1);
          const done = new Set(before.ended.filter((record) => record.done).map((record) => record.id));
          for (const pick of picks) {
            expect(pick).toMatchObject({ tick: before.ticks, at: step.event.at });
            // No job starts before each of its dependencies is complete.
            expect(before.waiting.find((item) => item.id === pick.job)?.deps.every((dep) => done.has(dep))).toBe(true);
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it("with an urgent tier, does not pick a job of a worse priority while an urgent job can start", async () => {
    const paramsArb = fc
      .record({
        agingMs: fc.constantFrom(0, 2 * HOUR, 24 * HOUR),
        overdue: fc.option(fc.record({ overdueAfterMs: fc.constantFrom(0, 20 * HOUR, 48 * HOUR), overdueMaxPriority: fc.integer({ min: 0, max: 3 }) }), { nil: null }),
        urgentMaxPriority: fc.integer({ min: 0, max: 3 }),
      })
      .map(({ agingMs, overdue, urgentMaxPriority }) => ({ agingMs, ...(overdue === null ? {} : { overdue: true, ...overdue }), urgent: true, urgentMaxPriority }));
    // The count of the picks where an urgent job and a job of a worse priority can start, so that the test is not empty.
    let contested = 0;
    await fc.assert(
      fc.property(initialArb, paramsArb, intentsArb, (initial, params, intents) => {
        const max = params.urgentMaxPriority;
        // The multiqueue policy of the package, with a check of each of its picks.
        const checked: PolicyDefinition = {
          ...MULTIQUEUE_POLICY,
          next: (view, resolved) => {
            const choice = MULTIQUEUE_POLICY.next(view, resolved);
            const paths = queuePaths(view.tree);
            const known = view.ready.filter((item) => paths.has(item.queue));
            if (known.some((item) => item.priority <= max)) {
              if (known.some((item) => item.priority > max)) contested += 1;
              expect(view.ready.find((item) => item.id === choice?.job)?.priority).toBeLessThanOrEqual(max);
            }
            return choice;
          },
        };
        scenarioOf(initial, { kind: "multiqueue", params }, intents, policyRegistry([checked]));
      }),
      { numRuns: 150, seed: seedOf("tick urgent tier") },
    );
    expect(contested).toBeGreaterThan(50);
  });

  it("keeps no slot idle: after a tick of the multiqueue policy, no job that can start still waits", async () => {
    await fc.assert(
      fc.property(initialArb, fc.constantFrom(...policies.slice(0, 4)), intentsArb, (initial, policy, intents) => {
        for (const step of scenarioOf(initial, policy, intents).steps) {
          if (step.event.type !== "tick") continue;
          expect(readyJobs(step.state).filter((item) => fits(step.state, item))).toEqual([]);
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe("the cost of a long queue", () => {
  it("reads the needs of the queue one time, not one time for each pick", () => {
    let reads = 0;
    const needs = new Proxy({ slot: 1 }, { ownKeys: (target) => ((reads += 1), Reflect.ownKeys(target)) });
    const waiting = Array.from({ length: 500 }, (_, k) => job(`j${k}`, { needs, queue: k % 2 === 0 ? "a" : "b" }));
    const { picks } = tick(state(FLAT, SLOTS(4), { waiting }), SHARES, T);
    expect(picks).toHaveLength(4);
    // Each pick makes two rooms of at most 4 running jobs, and one read for the queue.
    expect(reads).toBeLessThan(60);
  });

  it("gives the same tick for the list of the open jobs of a caller", () => {
    const ended = [{ id: "done", queue: "a", start: T - HOUR, end: T - MINUTE, done: true }];
    const before = state(FLAT, SLOTS(2), { ended, waiting: [job("a0", { deps: ["done"] }), job("a1", { deps: ["a0"] }), job("b0", { queue: "b" }), job("b1", { queue: "b" })] });
    const policy = resolvePolicy(SHARES, POLICIES);
    expect(tickWith(before, policy, T, undefined, { open: openJobs(before, T) })).toEqual(tickWith(before, policy, T));
    expect(tickWith(before, policy, T, undefined, { open: [] }).picks).toEqual([]);
  });

  it("gives the facts of each job with its own root, and one map for each gate", () => {
    const before = state(FLAT, SLOTS(1), { waiting: [job("a0"), job("a1"), job("big", { needs: { slot: 2 } })] });
    for (const open of [before.waiting, before.waiting.slice(0, 2), before.waiting.slice(2)]) {
      const gate = startGate(before, open, [], T);
      expect([...gate.facts].map(([id, facts]) => [id, facts.root])).toEqual(open.map((item) => [item.id, item.id]));
      expect(gate.facts).toBe(gate.facts);
    }
  });
});
