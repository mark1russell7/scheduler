import { enumerateSpace } from "@mark1russell7/strategy-space";
import { describe, expect, it } from "vitest";
import {
  POLICIES,
  SCENARIO_POLICY_SPACE,
  comparePlans,
  emptyState,
  forwardProblems,
  forwardRun,
  hybridPolicy,
  levelProblems,
  levelReorg,
  paceEvent,
  pacePlan,
  parseScenarioPolicy,
  pickDifference,
  planPicks,
  planValue,
  poolOf,
  poolSummary,
  poolText,
  placeJob,
  stateAt,
  policyOf,
  policyProblems,
  policyRegistry,
  policySpace,
  policyTable,
  policyTerm,
  replay,
  scenarioPolicyOf,
  scenarioRun,
  scenarioScore,
  slope,
  stateProblems,
  termProblems,
  tick,
  type ForwardInput,
  type Job,
  type LevelTree,
  type PlanInput,
  type QueueTree,
  type SchedulerEvent,
} from "./index.ts";
import { coreOf, tickOrder } from "../test/support.ts";
import { multiqueueOrder, multiqueueReplay } from "./multiqueue/index.ts";
import { simulate, simulateSpeedups, type SimulationInput } from "./simulate/index.ts";
import { compareLoads, runLoad, type LoadInput } from "./load/index.ts";
import { worthOf, worthPaths, type WorthItem } from "./worth/index.ts";
import { drawOf, footOf, type TreeFacts } from "./lease-tree.ts";
import { contextChoice, simulateTopologies, type ContextTerms } from "./topology/index.ts";

// These tests hold the examples of the README. Change the README and this file together.
describe("the examples of the README", () => {
  it("gives the policy of the engine for a scenario", () => {
    const queues: QueueTree = { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null, last: "other" };
    expect(scenarioRun({ id: "cost-of-delay", params: {} }, queues).policy).toEqual({ kind: "score-order" });
    expect(scenarioRun({ id: "fair-share", params: {} }, queues).tree.queues.map((queue) => queue.share)).toEqual([1, 1]);
    const gate = { value: 1, workTime: 1, priorityWeight: 8, dependents: 4, sizeWeight: 1 };
    const feature = { value: 20, workTime: 1, priorityWeight: 2, dependents: 0, sizeWeight: 1 };
    expect([gate, feature].map((job) => scenarioScore("value-per-size", job))).toEqual([1, 20]);
    expect([gate, feature].map((job) => scenarioScore("priority-reach-per-size", job))).toEqual([40, 2]);
  });

  it("gives the pool of two accounts and the value of a plan", () => {
    const DAY = 86_400_000;
    const accounts = [
      { account: "a", reading: { at: 0, percent: 90, resetsAt: 2 * DAY }, lastUsed: 0 },
      { account: "b", reading: { at: 0, percent: 20, resetsAt: 5 * DAY }, lastUsed: 0 },
    ];
    const pool = poolOf(accounts, { now: 0, budget: 1000, pace: 500 });
    expect(pool.left).toBeCloseTo(900, 9);
    expect(pool.forecast).toBe("empty");
    expect((pool.emptyAt ?? 0) / DAY).toBeCloseTo(1.8, 9);
    expect(poolText(poolSummary(pool), "The team")).toContain("The team uses");
    const shipped = [{ at: DAY, value: 2 }, { at: 3 * DAY, value: 5 }];
    expect(planValue({ shipped, start: 0, days: 3 })).toEqual({ value: [0, 2, 2, 7], velocity: [2, 0, 5], acceleration: [-2, 5] });
    expect(slope([0, 2, 2, 7])).toEqual([0, 2, 0, 5]);
    expect(slope([0, 2, 2, 7], 2)).toEqual([0, 2, 1, 2.5]);
  });

  it("gives the run of a seeded load, and the same jobs to each policy", () => {
    const load: LoadInput = {
      resources: [{ id: "memory", capacity: 4096 }, { id: "browser", capacity: 1 }],
      resource: "memory",
      tree: { queues: [{ id: "team-a", share: 1 }, { id: "team-b", share: 1 }], spill: null },
      streams: [
        {
          id: "day",
          burstsPerHour: 60,
          more: 0.5,
          gapMs: 20_000,
          kinds: [
            { id: "test", share: 9, durationMs: { law: { family: "lognormal", mu: 10.5, sigma: 1 } }, use: { law: { family: "lognormal", mu: 6, sigma: 0.7 } }, useOfLease: { law: 0.5 } },
            { id: "page", share: 1, durationMs: { law: 90_000 }, use: { law: 1500 }, useOfLease: { law: 0.75 }, needs: { browser: { law: 1 } } },
          ],
        },
      ],
      lease: { step: 64, min: 256 },
      policy: { kind: "lease-queue" },
      horizonMs: 3_600_000,
      seed: 1,
    };
    const { score, samples } = runLoad(load);
    expect(samples).toHaveLength(60);
    expect(score.jobs).toBeGreaterThan(60);
    expect(score.unusedLease).toBeGreaterThan(0.4);
    const rows = compareLoads(load, [
      { label: "in order", policy: { kind: "fifo" }, reservation: { afterMs: 0 } },
      { label: "shortest first", policy: { kind: "shortest-job" } },
    ]);
    expect(rows.map((row) => row.score.jobs === score.jobs)).toEqual([true, true]);
  });

  it("gives the worth of each item of a graph of impacts", () => {
    const items: WorthItem[] = [
      { ref: "tool", value: 0, hours: 4, speeds: [{ to: "app", factor: 2 }] },
      { ref: "app", value: 24, hours: 10, speeds: [{ to: "docs", factor: 1.25 }] },
      { ref: "docs", value: 48, hours: 20, groups: [{ id: "writing", share: 1 }] },
    ];
    const result = worthOf(items);
    expect(result.items.map((item) => item.direct)).toEqual([0, 720, 1440]);
    expect(result.items[1]?.gain).toBeCloseTo(8);
    expect(worthPaths(items, "tool").map((path) => path.refs.join(" > "))).toEqual(["tool > app", "tool > app > docs"]);
  });

  it("gives the picks of the first example", () => {
    const tree = { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null };
    const state = emptyState(tree, [{ id: "workers", capacity: 2 }]);
    const job = (id: string, queue: string, deps: readonly string[] = []): Job => ({
      id,
      queue,
      size: 1,
      needs: { workers: 1 },
      deps,
      priority: 1,
      affinity: null,
      since: 0,
    });
    const events: SchedulerEvent[] = [
      { type: "submit", at: 0, job: job("b1", "build") },
      { type: "submit", at: 0, job: job("b2", "build") },
      { type: "submit", at: 0, job: job("d1", "docs") },
      { type: "submit", at: 0, job: job("d2", "docs", ["b1"]) },
      { type: "tick", at: 0 },
      { type: "end", at: 60_000, job: "b1" },
      { type: "tick", at: 60_000 },
    ];
    const policy = { kind: "multiqueue" };
    expect(stateProblems(state)).toEqual([]);
    const { picks, state: after } = replay(state, policy, events);
    expect(picks.map((pick) => `${pick.tick}: ${pick.job}`)).toEqual(["0: b1", "0: d1", "1: b2"]);
    expect(after.waiting.map((item) => item.id)).toEqual(["d2"]);
    expect(stateProblems(after)).toEqual([]);

    const stored = JSON.stringify({ state, policy, events, picks });
    const record = JSON.parse(stored) as { state: typeof state; policy: typeof policy; events: SchedulerEvent[]; picks: typeof picks };
    expect(pickDifference(record.picks, replay(record.state, record.policy, record.events).picks)).toBeNull();
  });

  it("gives the picks of the forward run", () => {
    const HOUR = 3_600_000;
    const job = (id: string, queue: string, size: number, deps: readonly string[] = []): Job => ({
      id,
      queue,
      size,
      needs: { workers: 1 },
      deps,
      priority: 1,
      affinity: null,
      since: 0,
    });
    const input: ForwardInput = {
      state: {
        resources: [{ id: "workers", capacity: 2 }],
        tree: { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null },
        waiting: [job("b1", "build", 2), job("b2", "build", 1), job("d1", "docs", 1), job("d2", "docs", 1, ["b1"])],
        running: [],
        ended: [],
        warm: [],
        seed: 0,
        ticks: 0,
      },
      policy: { kind: "multiqueue" },
      start: 0,
      horizonMs: 24 * HOUR,
      unitMs: HOUR,
      lanes: { resource: "workers", lanes: [{ id: "w1" }, { id: "w2" }] },
    };
    expect(forwardProblems(input)).toEqual([]);
    const { picks, unplanned } = forwardRun(input);
    expect(picks.map((pick) => `${pick.lane}: ${pick.job} at ${pick.start / HOUR} h`)).toEqual(["w1: b1 at 0 h", "w2: d1 at 0 h", "w2: b2 at 1 h", "w1: d2 at 2 h"]);
    expect(unplanned).toEqual([]);
    const rows = policyTable(input, [{ kind: "multiqueue" }, { kind: "shortest-job" }]);
    expect(rows.map((row) => `${row.policy.kind}: ${row.spanMs / HOUR} h, use ${row.use["workers"]?.toFixed(3)}`)).toEqual(["multiqueue: 3 h, use 0.833", "shortest-job: 4 h, use 0.625"]);
    // The example of the records of the picks.
    const plan = planPicks({ ...input, horizonMs: undefined } satisfies PlanInput);
    expect(plan.picks.map((pick) => `${pick.worker}: ${pick.job} (passed ${pick.passed.length})`)).toEqual(["w1: b1 (passed 0)", "w2: d1 (passed 1)"]);
    const fifo = planPicks({ ...input, horizonMs: undefined, policy: { kind: "fifo" } });
    const day = planPicks({ ...input, horizonMs: 24 * 3_600_000 });
    expect([0, 1, 4].map((hour) => stateAt(day, day.start + hour * 3_600_000).counts.done)).toEqual([0, 1, 4]);
    expect(comparePlans(plan, fifo).counts.same).toBe(1);
    expect(comparePlans(plan, fifo).changes.map((change) => `${change.job} ${change.kind}`)).toEqual(["b1 same", "d1 dropped", "b2 added"]);
  });

  it("gives the machine of the job", () => {
    const placement = placeJob({
      job: { home: "one", needs: { memory: 4 } },
      machines: [
        { id: "one", capacity: { memory: 8 }, free: { memory: 1 }, roomMs: 60_000, copyMs: 0 },
        { id: "two", capacity: { memory: 8 }, free: { memory: 6 }, roomMs: 0, copyMs: 5_000 },
      ],
    });
    expect(placement).toMatchObject({ machine: "two", cause: "earlier", readyMs: 5000 });
  });

  it("gives the picks of the flat entry", () => {
    const candidate = (ref: string, queue: string) => ({ ref, queue, priority: 1, repo: null, since: 0 });
    const picks = multiqueueOrder({
      queues: [
        { id: "a", share: 3 },
        { id: "b", share: 1 },
      ],
      spill: null,
      candidates: [candidate("a/0", "a"), candidate("a/1", "a"), candidate("a/2", "a"), candidate("b/0", "b")],
      claims: {},
      warm: [],
      now: 0,
      agingMs: 0,
    });
    expect(picks.map((pick) => pick.candidate.ref)).toEqual(["a/0", "a/1", "b/0", "a/2"]);
  });

  it("gives the picks of the flat entry with the tiers of the overdue rule", () => {
    const DAY = 86_400_000;
    const job = (ref: string, queue: string, priority: number, since: number) => ({ ref, queue, priority, repo: null, since });
    const input = {
      queues: [
        { id: "a", share: 1 },
        { id: "b", share: 1 },
      ],
      spill: null,
      candidates: [job("a/late", "a", 1, 0), job("a/new", "a", 0, 2 * DAY), job("b/new", "b", 0, 2 * DAY)],
      claims: { b: 3 },
      warm: [],
      now: 2 * DAY,
      agingMs: 0,
    };
    expect(multiqueueOrder({ ...input, overdue: { afterMs: DAY, maxPriority: 1 } }).map((pick) => pick.candidate.ref)).toEqual(["a/new", "a/late", "b/new"]);
    const tiers = [
      { afterMs: 0, maxPriority: 0 },
      { afterMs: DAY, maxPriority: 1 },
    ];
    expect(multiqueueOrder({ ...input, overdue: tiers }).map((pick) => pick.candidate.ref)).toEqual(["a/new", "b/new", "a/late"]);
    // With a rank, the order of the candidates decides in a queue.
    const near = (ref: string, affinity: number, since: number) => ({ ref, queue: "a", priority: 1, repo: null, affinity, since });
    const files = { ...input, candidates: [near("old", 0, 0), near("half", 0.5, DAY), near("all", 1, DAY)], now: DAY };
    expect(multiqueueOrder(files).map((pick) => pick.candidate.ref)).toEqual(["all", "half", "old"]);
    expect(multiqueueOrder({ ...files, overdue: { afterMs: DAY, maxPriority: 1 } }).map((pick) => pick.candidate.ref)).toEqual(["old", "all", "half"]);
    expect(multiqueueOrder({ ...input, ranked: true }).map((pick) => pick.candidate.ref)).toEqual(["a/late", "a/new", "b/new"]);
    // The params of the engine policy give the same tiers and the same picks.
    const params = { overdue: true, overdueAfterMs: DAY, overdueMaxPriority: 1, urgent: true, urgentMaxPriority: 0 };
    expect(coreOf({ ...input, overdue: tiers }).policy.params).toMatchObject(params);
    expect(tickOrder({ ...input, overdue: tiers }).map((pick) => pick.candidate.ref)).toEqual(["a/new", "b/new", "a/late"]);
  });

  it("lets a share of a host grow when the pool gives a slot", () => {
    const tree: LevelTree = {
      policies: { host: "in-order", vm: "most-room" },
      boxes: [
        { id: "host", level: "host", capacity: 100, reserve: 4, shares: [{ id: "pool", limit: 48, floor: 16, step: 8 }, { id: "agents", limit: 40, floor: 20, box: "agents-vm" }] },
        { id: "agents-vm", level: "vm", capacity: 40, shares: [{ id: "builds", limit: 24, floor: 8 }] },
      ],
    };
    expect(levelProblems(tree)).toEqual([]);
    expect(levelReorg(tree, { box: "host", share: "agents", amount: 16 }).steps).toEqual([
      { box: "host", share: "pool", from: 48, to: 40 },
      { box: "host", share: "agents", from: 40, to: 56 },
      { box: "agents-vm", share: null, from: 40, to: 56 },
    ]);
  });

  it("gives good policies from the strategy space", () => {
    const space = policySpace(POLICIES);
    const policies = enumerateSpace(space, { mode: "sample", n: 30, seed: 7 }).map(policyOf);
    expect(policies).toHaveLength(30);
    for (const policy of policies) expect(policyProblems(policy, POLICIES)).toEqual([]);
  });

  it("gives the policy of a scenario and good blocks from its strategy space", () => {
    const parsed = parseScenarioPolicy({ id: "multiqueue", params: { agingHours: 6 } });
    expect(parsed.policy).toEqual({ id: "multiqueue", params: { agingHours: 6, windowHours: 24 } });
    const blocks = enumerateSpace(SCENARIO_POLICY_SPACE, { mode: "sample", n: 10, seed: 7 }).map(scenarioPolicyOf);
    expect(blocks).toHaveLength(10);
    for (const block of blocks) expect(parseScenarioPolicy(block).problems).toEqual([]);
  });

  it("gives the picks of the hybrid policy", () => {
    const term = {
      combinator: "sequence",
      args: [policyTerm({ kind: "fair-share" }), policyTerm({ kind: "earliest-deadline" })],
    };
    expect(termProblems(term)).toEqual([]);
    const registry = policyRegistry([...POLICIES.values(), hybridPolicy("deadline-in-share", term)]);

    const tree = { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null };
    const job = (id: string, queue: string, deadline: number): Job => ({
      id,
      queue,
      size: 1,
      needs: { workers: 1 },
      deps: [],
      priority: 1,
      affinity: null,
      since: 0,
      deadline,
    });
    const waiting = [job("b1", "build", 9000), job("b2", "build", 5000), job("b3", "build", 7000), job("d1", "docs", 8000), job("d2", "docs", 1000)];
    const state = { ...emptyState(tree, [{ id: "workers", capacity: 3 }]), waiting };
    expect(tick(state, { kind: "deadline-in-share" }, 0, registry).picks.map((pick) => pick.job)).toEqual(["b2", "d2", "b3"]);
    expect(tick(state, { kind: "fair-share" }, 0, registry).picks.map((pick) => pick.job)).toEqual(["b1", "d1", "b2"]);
    expect(tick(state, { kind: "earliest-deadline" }, 0, registry).picks.map((pick) => pick.job)).toEqual(["d2", "b2", "b3"]);
    const fifo = policyTerm({ kind: "fifo" });
    expect(termProblems({ combinator: "fallback", args: [fifo, fifo] })).toEqual(["The term fallback at the root has the same argument two times."]);
  });

  it("gives the curve, the group and the worth of the simulator", () => {
    const input: SimulationInput = {
      jobs: [
        { id: "a", size: 1, value: 2, group: "g" },
        { id: "b", size: 2, value: 3, deps: ["a"], group: "g" },
      ],
      workers: 1,
      horizonDays: 10,
      policy: { kind: "fifo" },
      runs: 1,
      seed: 1,
      worthOf: ["a"],
    };
    const result = simulate(input);
    expect(result.curve.value.map((band) => band.p50)).toEqual([0, 2, 2, 5, 5, 5, 5, 5, 5, 5, 5]);
    expect(result.groups[0]).toEqual({ group: "g", p50: 3, p80: 3, finished: 1, chain: { a: 1, b: 1 } });
    expect(result.worth[0]?.estimate).toBe(39);
  });

  it("gives the volume of an input with other speedup edges", () => {
    const input: SimulationInput = {
      jobs: [
        { id: "tool", size: 1 },
        { id: "app", size: 4, value: 2, deps: ["tool"] },
      ],
      workers: 1,
      horizonDays: 10,
      policy: { kind: "fifo" },
      runs: 1,
      seed: 1,
      speedups: [{ job: "tool", factor: 2, target: { kind: "workers" } }],
    };
    const { base, rows } = simulateSpeedups(input, [{ label: "no edges", speedups: [] }]);
    expect([base.volume.estimate, rows[0]?.volume.estimate, rows[0]?.difference.estimate, rows[0]?.equalRuns]).toEqual([14, 10, -4, 0]);
  });

  it("gives the count and the event of the pace example", () => {
    const HOURS = 3_600_000;
    const readings = [{ at: 0, used: 0, units: 0 }, { at: 24 * HOURS, used: 24, units: 2 }];
    const plan = pacePlan({ window: { start: 0, end: 168 * HOURS }, now: 24 * HOURS, readings, units: 2 });
    expect(plan).toMatchObject({ count: 1, perUnitHour: 0.5, used: 24 });
    expect(paceEvent(plan, "sessions", 24 * HOURS)).toEqual({ type: "capacity", at: 86_400_000, resource: "sessions", capacity: 1 });
  });
  it("gives the room and the draw of the lease tree", () => {
    const nodes = [
      { id: "driver", parent: null, hold: 3000, used: 500 },
      { id: "worker", parent: "driver", hold: 1000, used: 400 },
      { id: "test", parent: "worker", hold: 1500, used: 1200 },
    ];
    const facts: TreeFacts = {
      children: (id) => nodes.filter((node) => node.parent === id).map((node) => node.id),
      hold: (id) => nodes.find((node) => node.id === id)?.hold ?? 0,
      used: (id) => nodes.find((node) => node.id === id)?.used ?? 0,
    };
    expect(footOf("worker", facts)).toBe(1900);
    const draw = drawOf(1500, [{ id: "worker", unused: 600 }, { id: "driver", unused: 1500 }], 0);
    expect(draw.chain).toEqual([{ id: "worker", amount: 600 }, { id: "driver", amount: 900 }]);
  });
  it("gives the context choice and the rows of the topology example", () => {
    const price = { read: 0.05, write: 1.25, output: 5 };
    const meter = { read: 1, write: 1, output: 1 };
    const context: ContextTerms = {
      cap: { cap: 217_000, post: 105_000 },
      live: { growth: 1_388, output: 618 },
      worker: { start: 60_000, cached: 0.34, growth: 2_125, output: 793 },
      clear: { fixed: 55_000, item: 5_000 },
      fork: { parent: 60_000, item: 5_000 },
    };
    const choice = contextChoice(30, context, price);
    expect(choice.live).toBe("continue");
    expect(choice.choice).toBe("clear");
    expect(choice.costs.continue).toBeCloseTo(431013, 6);
    expect(choice.costs.clear).toBeCloseTo(267191.4, 6);
    expect(choice.costs.fresh).toBeCloseTo(376638.75, 6);
    expect(choice.costs.fork).toBeCloseTo(342618.75, 6);
    const result = simulateTopologies({
      items: [
        { id: "a", size: "S", repository: "web" },
        { id: "b", size: "M", repository: "web", deps: ["a"] },
        { id: "c", size: "M", repository: "api" },
      ],
      calls: { S: 30, M: 67 },
      policies: ["T3", "T4", "T7"],
      units: { price, meter },
      context,
      speed: { pace: 1, startHours: 0.1 },
      wip: 3,
      limits: { nonWorkers: 0 },
      runs: 1,
      seed: 1,
    });
    const rows = result.rows.map((row) => [row.policy, Math.round(row.cost["price"]?.total.p50 ?? 0), row.finishHours?.p50]);
    expect(rows.map(([policy, cost]) => [policy, cost])).toEqual([["T3", 2356204], ["T4", 2211426], ["T7", 1621997]]);
    expect(rows.map(([, , finish]) => finish)).toEqual([3, expect.closeTo(2.2, 9), 2]);
  });
});

describe("the example of the context plan in the README", () => {
  it("gives the plan of the example", async () => {
    const { contextPlan } = await import("./context/index.ts");
    const live = { growth: 1388, output: 618, compaction: { max: 217_000, after: 105_000 } };
    const plan = contextPlan({
      calls: 30,
      weights: { read: 0.05, write: 1.25, output: 5 },
      live,
      cacheLifeMinutes: 5,
      session: { idleMinutes: 1 },
      clear: { fixed: 55_000, job: 5_000 },
      fresh: { context: 60_000, cached: 0.34, terms: { ...live, growth: 2125, output: 793 } },
    });
    expect(plan.choice).toBe("clear");
    expect(plan.costs.map((cost) => [cost.policy, Number(cost.ratio?.toFixed(2))])).toEqual([
      ["continue", 1],
      ["clear", 0.62],
      ["fresh", 0.87],
    ]);
  });
});

describe("the example of the replay of a pick history in the README", () => {
  it("gives the pick of the policy at each start of the history", () => {
    const HOUR = 3_600_000;
    const open = [{ from: 0, until: null, since: 0 }];
    const { picks, idle } = multiqueueReplay({
      queues: [{ id: "build", share: 1 }, { id: "docs", share: 1 }],
      spill: null,
      jobs: [
        { ref: "build/1", queue: "build", priority: 1, repo: "app", open, runMs: 2 * HOUR },
        { ref: "build/2", queue: "build", priority: 1, repo: "app", open, runMs: HOUR },
        { ref: "docs/1", queue: "docs", priority: 2, repo: "site", open, runMs: HOUR },
      ],
      starts: [{ at: 0, worker: "one" }, { at: HOUR, worker: "two" }, { at: 3 * HOUR, worker: "one" }],
      agingMs: 0,
      servedMs: 24 * HOUR,
    });
    expect(picks.map((pick) => pick.ref)).toEqual(["build/1", "docs/1", "build/2"]);
    expect(idle).toEqual([]);
  });
});
