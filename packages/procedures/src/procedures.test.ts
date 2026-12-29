/** The tests of the procedures: each one gives the value of the plain function of the engine, and refuses a bad input. */
import { comparePlans, explain, forwardRun, parseScenarioPolicy, planPicks, policyTable, recordTick, replay, stateAt, tick, type Job, type PolicySpec, type SchedulerEvent, type SchedulerState } from "@mark1russell7/scheduler";
import { multiqueueOrder, type MultiqueueCandidate, type OverdueRule } from "@mark1russell7/scheduler/multiqueue";
import { SIMULATION_MAX_RUNS, type Simulation, type SimulationInput, type SizeFit } from "@mark1russell7/scheduler/simulate";
import { contextChoice, simulateTopologies, type TopologyInput, type TopologySimulation } from "@mark1russell7/scheduler/topology";
import { seedOf } from "@mark1russell7/rigor-generators";
import { createRegistry, invokePath, outputValue } from "@procedures/client";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CASES, REFUSED_CASES } from "../test/support.ts";
import { schedulerModule, schedulerProcedures, type MultiqueueCallInput } from "./index.ts";

const registry = createRegistry(schedulerModule);
/** This function calls a procedure with the JSON form of an input, as a call over a wire does. */
const call = async (name: string, input: unknown): Promise<unknown> => {
  const path = ["scheduler", name];
  return outputValue(await invokePath(path, JSON.parse(JSON.stringify(input)) as unknown, { registry }), path);
};
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

/** The arbitrary of a size: a number or a law. */
const sizeArb: fc.Arbitrary<Job["size"]> = fc.oneof(
  fc.integer({ min: 0, max: 50 }),
  fc.constantFrom<Job["size"]>(
    { family: "lognormal", mu: 1, sigma: [0.2, 0.5] },
    { family: "pareto", scale: 1, shape: 2 },
    { family: "zipf", n: 5, exponent: 1 },
    { family: "beta", a: 2, b: 3 },
    { family: "recorded", values: [1, 2, 5] },
    { family: "mixture", parts: [{ weight: 1, part: { family: "recorded", values: [3] } }, { weight: 2, part: { family: "beta", a: 1, b: 1 } }] },
  ),
);

/** The arbitrary of the jobs of a state. A job depends only on an earlier job, so the dependencies have no cycle. */
const jobsArb: fc.Arbitrary<Job[]> = fc
  .array(
    fc.record(
      {
        queue: fc.constantFrom("a", "b.x", "b.y"),
        size: sizeArb,
        needs: fc.record({ cpu: fc.integer({ min: 0, max: 3 }), mem: fc.integer({ min: 0, max: 3 }) }, { requiredKeys: [] }),
        dep: fc.option(fc.nat(), { nil: null }),
        priority: fc.integer({ min: 0, max: 3 }),
        affinity: fc.constantFrom(null, "k1", "k2"),
        since: fc.integer({ min: 0, max: 1000 }),
        deadline: fc.integer({ min: 0, max: 5000 }),
      },
      { requiredKeys: ["queue", "size", "needs", "dep", "priority", "affinity", "since"] },
    ),
    { maxLength: 10 },
  )
  .map((rows) => rows.map(({ dep, ...row }, i): Job => ({ ...row, id: `j${i}`, deps: dep === null || i === 0 ? [] : [`j${dep % i}`] })));

const stateArb: fc.Arbitrary<SchedulerState> = fc
  .record({ waiting: jobsArb, cpu: fc.integer({ min: 0, max: 6 }), mem: fc.integer({ min: 0, max: 6 }), seed: fc.nat(), reserve: fc.boolean() })
  .map(({ waiting, cpu, mem, seed, reserve }) => ({
    resources: [{ id: "cpu", capacity: cpu }, { id: "mem", capacity: mem }],
    tree: { queues: [{ id: "a", share: 2 }, { id: "b", share: 1, queues: [{ id: "b.x", share: 1 }, { id: "b.y", share: 3 }], spill: "b.x" }], spill: null },
    waiting,
    running: [],
    ended: [],
    warm: ["k1"],
    seed,
    ticks: 0,
    ...(reserve ? { reservation: { afterMs: 500 } } : {}),
  }));

const policyArb: fc.Arbitrary<PolicySpec> = fc.constantFrom(
  { kind: "multiqueue" },
  { kind: "fifo" },
  { kind: "shortest-job" },
  { kind: "fair-share" },
  { kind: "lottery" },
  { kind: "drf" },
  { kind: "backfill" },
  { kind: "conservative-backfill" },
);

const overdueArb: fc.Arbitrary<OverdueRule> = fc.record({ afterMs: fc.constantFrom(0, 500), maxPriority: fc.integer({ min: 0, max: 2 }) });

/** The arbitrary of a call of the flat multiqueue. The queue `d` is not in the list of the queues, so its candidates get no pick. */
const multiqueueArb: fc.Arbitrary<MultiqueueCallInput> = fc.record(
  {
    queues: fc.tuple(...["a", "b", "c"].map((id) => fc.record({ id: fc.constant(id), share: fc.integer({ min: 1, max: 5 }), first: fc.boolean() }, { requiredKeys: ["id", "share"] }))),
    spill: fc.constantFrom(null, "b"),
    candidates: fc
      .array(fc.record({ queue: fc.constantFrom("a", "b", "c", "d"), priority: fc.integer({ min: 0, max: 3 }), repo: fc.constantFrom(null, "r1", "r2"), affinity: fc.constantFrom(0, 0.5, 1), since: fc.integer({ min: 0, max: 1000 }) }), { maxLength: 12 })
      .map((list): MultiqueueCandidate[] => list.map((each, i) => ({ ref: `c${i}`, ...each }))),
    ranked: fc.boolean(),
    claims: fc.dictionary(fc.constantFrom("a", "b", "c"), fc.integer({ min: 0, max: 3 })),
    served: fc.dictionary(fc.constantFrom("a", "b", "c"), fc.integer({ min: 0, max: 3 })),
    warm: fc.constantFrom<string[]>([], ["r1"]),
    now: fc.constant(1000),
    agingMs: fc.constantFrom(0, 400),
    overdue: fc.oneof(overdueArb, fc.array(overdueArb, { maxLength: 3 })),
    limit: fc.nat({ max: 14 }),
  },
  { requiredKeys: ["queues", "spill", "candidates", "claims", "warm", "now", "agingMs"] },
);

describe("the procedures of the scheduler", () => {
  it.each(CASES)("gives the value of the plain function: scheduler.$name", async ({ name, input, expected }) => {
    expect(await call(name, input)).toEqual(expected());
  });

  it("gives the same values as the engine on random states, policies and events", async () => {
    await fc.assert(
      fc.asyncProperty(stateArb, policyArb, fc.integer({ min: 1000, max: 4000 }), async (state, policy, now) => {
        const ticked = tick(state, policy, now);
        expect(await call("tick", { state, policy, now })).toEqual(asJson(ticked));
        // The state after the tick has running jobs.
        expect(await call("explain", { state: ticked.state, policy, now })).toEqual(asJson(explain(ticked.state, now, { policy })));
        const events: SchedulerEvent[] = [
          ...state.waiting.map((job): SchedulerEvent => ({ type: "submit", at: now, job })),
          { type: "warm", at: now, keys: ["k2"] },
          { type: "tick", at: now },
          { type: "capacity", at: now + 1, resource: "cpu", capacity: 4 },
          { type: "tick", at: now + 2 },
        ];
        const initial = { ...state, waiting: [] };
        expect(await call("replay", { state: initial, policy, events })).toEqual(asJson(replay(initial, policy, events)));
        const run = { state, policy, start: now, horizonMs: 60, durations: { kind: "draw", seed: 3 } as const };
        expect(await call("forward", run)).toEqual(asJson(forwardRun(run)));
        expect(await call("picks", { state, policy, now })).toEqual(asJson(recordTick(state, policy, now)));
        const plan = planPicks(run);
        const fifo = planPicks({ ...run, policy: { kind: "fifo" } });
        expect(await call("plan", run)).toEqual(asJson(plan));
        expect(await call("compare", { base: plan, other: fifo })).toEqual(asJson(comparePlans(plan, fifo)));
        expect(await call("state", { plan, at: now + 5 })).toEqual(asJson(stateAt(plan, now + 5)));
        const { policy: _policy, ...table } = run;
        const policies = [policy, { kind: "fifo" }];
        expect(await call("table", { ...table, policies })).toEqual(asJson(policyTable(table, policies)));
        const block = { id: policy.kind === "fair-share" ? "fair-share" : "multiqueue", params: { agingHours: now / 10 } };
        expect(await call("scenarioPolicy", { policy: block })).toEqual(asJson(parseScenarioPolicy(block)));
      }),
      { seed: seedOf("scheduler procedures: equal to the engine"), numRuns: 100 },
    );
  });

  it("gives the picks of the flat multiqueue on random queues, first queues, ranks, tiers and limits", async () => {
    await fc.assert(
      fc.asyncProperty(multiqueueArb, async (input) => {
        const { picks } = (await call("multiqueue", input)) as { picks: readonly { readonly candidate: MultiqueueCandidate }[] };
        expect(picks).toEqual(asJson(multiqueueOrder(input, input.limit)));
        // While a first queue has a candidate, no other queue gets a pick, also over a call.
        const firstQueues = new Set(input.queues.filter((queue) => queue.first === true).map((queue) => queue.id));
        const waiting = input.candidates.filter((each) => firstQueues.has(each.queue)).length;
        expect(picks.slice(0, waiting).filter((pick) => !firstQueues.has(pick.candidate.queue))).toEqual([]);
      }),
      { seed: seedOf("scheduler procedures: the flat multiqueue"), numRuns: 300 },
    );
  });

  it("names each problem of the queues of the flat multiqueue in the error", async () => {
    const input = { queues: [{ id: "a", share: 0 }], spill: "z", candidates: [], claims: {}, warm: [], now: 0, agingMs: 0 };
    await expect(call("multiqueue", input)).rejects.toMatchObject({ message: "The queue a needs a share above 0. The spill queue z is not in the list of queues." });
    for (const limit of [-1, 0.5]) await expect(call("multiqueue", { ...input, queues: [], spill: null, limit })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it.each(REFUSED_CASES)("gives VALIDATION_ERROR with the message of the engine: scheduler.$name", async ({ name, refused }) => {
    await expect(call(name, refused)).rejects.toMatchObject({ code: "VALIDATION_ERROR", path: ["scheduler", name], cause: expect.any(RangeError) as unknown });
  });

  it.each(CASES)("refuses an unknown field of the call and a state with no jobs: scheduler.$name", async ({ name, input }) => {
    await expect(call(name, { ...input, polcy: {} })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(call(name, { ...input, state: { resources: [] } })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("keeps a field of a job that the schema does not know", async () => {
    const [first] = CASES;
    const input = structuredClone(first?.input) as { state: { waiting: Record<string, unknown>[] } };
    for (const job of input.state.waiting) job["label"] = "kept";
    const out = (await call("tick", input)) as { state: { running: { job: Record<string, unknown> }[] } };
    expect(out.state.running.map((run) => run.job["label"])).toEqual(["kept", "kept"]);
  });

  it("compares rows that have only the ranked times, and tells a move in the order", async () => {
    const times = { worker: null, at: 5, end: 9 };
    const base = { picks: [{ job: "x", rank: 1, ...times }, { job: "y", rank: 2, ...times }] };
    const other = { picks: [{ job: "y", rank: 1, ...times }, { job: "x", rank: 2, ...times }] };
    const out = await call("compare", { base, other });
    expect(out).toEqual(comparePlans(base, other));
    expect(out).toMatchObject({ changes: [{ job: "x", kind: "order", rankShift: 1 }, { job: "y", kind: "order", rankShift: -1 }], counts: { order: 2, same: 0 } });
  });

  it("gives the problems of a bad scenario block as a value, not as an error", async () => {
    expect(await call("scenarioPolicy", { policy: { id: "random" } })).toEqual({ policy: null, id: null, problems: [expect.stringContaining("policy.id needs one of")] });
    expect(await call("scenarioPolicy", {})).toEqual({ policy: null, id: null, problems: ["policy needs an object with an id."] });
    expect(await call("scenarioPolicy", { policy: { id: "worth-per-token" } })).toEqual({ policy: { id: "worth-per-token", params: { values: "priors" } }, id: "worth-per-token", problems: [] });
  });

  it("declares no effect for each procedure", () => {
    expect(schedulerProcedures.map((procedure) => procedure.path.join("."))).toEqual([
      "scheduler.tick",
      "scheduler.replay",
      "scheduler.explain",
      "scheduler.forward",
      "scheduler.picks",
      "scheduler.plan",
      "scheduler.compare",
      "scheduler.state",
      "scheduler.place",
      "scheduler.table",
      "scheduler.scenarioPolicy",
      "scheduler.contextPlan",
      "scheduler.affinity",
      "scheduler.parents",
      "scheduler.topology",
      "scheduler.contextChoice",
      "scheduler.pace",
      "scheduler.pool",
      "scheduler.poolAccounts",
      "scheduler.planValue",
      "scheduler.slope",
      "scheduler.levelCheck",
      "scheduler.levelReorg",
      "scheduler.scenarioRun",
      "scheduler.scenarioScores",
      "scheduler.multiqueue",
      "scheduler.multiqueueReplay",
      "scheduler.worth",
      "scheduler.simulate",
      "scheduler.simulateCompare",
      "scheduler.simulateSpeedups",
      "scheduler.simulateReplay",
      "scheduler.sizeFit",
      "scheduler.prune",
      "scheduler.load",
      "scheduler.loadCompare",
    ]);
    for (const procedure of schedulerProcedures) expect(procedure.metadata).toMatchObject({ effects: { reads: [], writes: [] } });
  });
});

describe("the simulator over the procedures", () => {
  const input = CASES.find((each) => each.name === "simulate")?.input as SimulationInput;

  it("gives a record that the replay accepts after the trip through JSON, and a difference for a changed record", async () => {
    const { record } = (await call("simulate", input)) as Simulation;
    expect(await call("simulateReplay", { record, input })).toEqual({ same: true, record, problems: [] });
    const changed = { ...record, volume: { ...record.volume, estimate: record.volume.estimate + 1 } };
    expect(await call("simulateReplay", { record: changed, input })).toEqual({ same: false, record, problems: ["volume"] });
    expect(await call("simulateReplay", { record, input: { ...input, seed: input.seed + 1 } })).toMatchObject({ same: false, problems: ["The input does not have the hash of the record."] });
  });

  it("gives laws that a simulation takes as its sizes", async () => {
    const records = [1, 2, 4, 3].map((days) => ({ size: "S", days }));
    const { laws } = (await call("sizeFit", { records })) as SizeFit;
    const jobs = [{ id: "a", size: "S", value: 1 }];
    expect(await call("simulate", { ...input, jobs, sizes: laws, speedups: [], arrivals: [], tree: undefined, worthOf: [] })).toMatchObject({ worth: [] });
  });

  it("refuses more runs than the limit of the simulator before a run starts", async () => {
    await expect(call("simulate", { ...input, runs: SIMULATION_MAX_RUNS + 1 })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("the topology presets over the procedures", () => {
  const PRESETS = ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9"];
  const small = CASES.find((each) => each.name === "topology")?.input as TopologyInput;
  // The presets with subagents, forks or worker classes read the terms of the parents and the terms of each class.
  const input: TopologyInput = {
    ...small,
    policies: PRESETS,
    parents: { callsPerHour: 6, resultTokens: 2_000, keepWarmOutput: 50, cacheLifeMinutes: 5 },
    classes: { small: { weight: 0.5, escalation: 0.2, nextWeight: 1 }, large: { weight: 1, escalation: 0, nextWeight: 2 } },
  };

  it("gives a result for each preset T1 to T9, and the same record for the same seed", async () => {
    const first = (await call("topology", input)) as TopologySimulation;
    expect(first).toEqual(asJson(simulateTopologies(input)));
    expect(first.rows.map((row) => row.policy)).toEqual(PRESETS);
    const again = (await call("topology", input)) as TopologySimulation;
    expect(again.record).toEqual(first.record);
    const other = (await call("topology", { ...input, seed: input.seed + 1 })) as TopologySimulation;
    expect(other.record).not.toEqual(first.record);
  });

  it("gives the context choice of the plain function for each count of calls", async () => {
    const { weights, context } = CASES.find((each) => each.name === "contextChoice")?.input as { weights: Parameters<typeof contextChoice>[2]; context: Parameters<typeof contextChoice>[1] };
    for (const calls of [1, 30, 67, 142, 600]) expect(await call("contextChoice", { calls, context, weights })).toEqual(asJson(contextChoice(calls, context, weights)));
  });
});
