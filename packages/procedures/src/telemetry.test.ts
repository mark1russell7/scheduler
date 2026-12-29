/** The tests of the telemetry: each call gives one span, the metrics and one log record. A good call writes no text of its input. */
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { context, metrics, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { Client, createRegistry, LocalTransport, pathToMethod } from "@procedures/client";
import { emptyState, type Job, type SchedulerEvent, type SchedulerState } from "@mark1russell7/scheduler";
import type { LoadInput, LoadRun } from "@mark1russell7/scheduler/load";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CASES, PRIVATE_TEXT, REFUSED_CASES } from "../test/support.ts";
import { OTHER_POLICY, policyId, schedulerModule, SCHEDULER_METRICS, SCHEDULER_SCOPE } from "./index.ts";
import { observed } from "./telemetry.ts";

const capture = captureTelemetry();
const client = new Client({ transport: new LocalTransport({ registry: createRegistry(schedulerModule) }) });
let unregister: () => void = () => undefined;

const call = (name: string, input: object): Promise<unknown> => client.call(pathToMethod(["scheduler", name]), input);
const engineSpans = async () => (await capture.spans()).filter((span) => span.instrumentationScope.name === SCHEDULER_SCOPE);
const engineRecords = async () => (await capture.logRecords()).filter((record) => record.instrumentationScope.name === SCHEDULER_SCOPE);
/** This function gives the attribute of the policy ids of a case for the span and the log record. */
const policyOf = (policyIds: string | readonly string[] | undefined): Record<string, string | readonly string[]> =>
  policyIds === undefined ? {} : { "scheduler.policy": policyIds };
/** This function gives the attribute of the policy id of a case for a metric point: only a call with one policy has it. */
const pointPolicyOf = (policyIds: string | readonly string[] | undefined): Record<string, string> =>
  typeof policyIds === "string" ? { "scheduler.policy": policyIds } : {};
/** This function gives the points of the metrics of the package, in the order of their names. */
const enginePoints = async () => {
  const names = Object.values(SCHEDULER_METRICS);
  return (await capture.metricPoints()).filter((point) => names.includes(point.name)).sort((a, b) => a.name.localeCompare(b.name));
};
/** The count of one call: a sum with the value 1. */
const ONE_CALL = { type: "sum", value: 1 };
/** The duration of one call: a histogram with one value. */
const ONE_DURATION = { type: "histogram", value: expect.objectContaining({ count: 1 }) as unknown };

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  unregister = capture.register();
});

beforeEach(() => capture.reset());

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  unregister();
  await capture.shutdown();
  context.disable();
});

describe("the telemetry of a call", () => {
  it.each(CASES)("gives one span inside the span of the call, with the policy id and the counts: scheduler.$name", async ({ name, input, counts, policyIds }) => {
    await call(name, input);
    const spans = await engineSpans();
    expect(spans.map((span) => span.name)).toEqual([`scheduler.${name} engine`]);
    const [span] = spans;
    expect(span?.kind).toBe(SpanKind.INTERNAL);
    expect(span?.attributes).toEqual({ "scheduler.procedure": `scheduler.${name}`, ...policyOf(policyIds), ...counts });
    const parent = (await capture.spans()).find((each) => each.name === `scheduler.${name}` && each.kind === SpanKind.CLIENT);
    expect(span?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(span?.spanContext().traceId).toBe(parent?.spanContext().traceId);
  });

  it.each(CASES)("gives one point of the count and one of the duration: scheduler.$name", async ({ name, input, policyIds }) => {
    await call(name, input);
    const attributes = { "scheduler.procedure": `scheduler.${name}`, ...pointPolicyOf(policyIds) };
    expect(await enginePoints()).toEqual([
      { name: "scheduler.call.duration", attributes, ...ONE_DURATION },
      { name: "scheduler.calls", attributes, ...ONE_CALL },
    ]);
  });

  it.each(CASES)("gives one log record in the trace of the span: scheduler.$name", async ({ name, input, counts, policyIds }) => {
    await call(name, input);
    const records = await engineRecords();
    expect(records.map((record) => [record.severityText, record.body])).toEqual([["INFO", `scheduler.${name} is complete`]]);
    expect(records[0]?.attributes).toEqual({ "scheduler.procedure": `scheduler.${name}`, ...policyOf(policyIds), ...counts });
    const [span] = await engineSpans();
    expect(records[0]?.spanContext).toMatchObject({ traceId: span?.spanContext().traceId, spanId: span?.spanContext().spanId });
  });

  // The input of `scheduler.slope` has numbers only, so it has no text to keep out.
  it.each(CASES.filter(({ name }) => name !== "slope"))("writes no text of the input of a good call: scheduler.$name", async ({ name, input }) => {
    expect(JSON.stringify(input)).toContain(PRIVATE_TEXT);
    await call(name, input);
    for (const { name: spanName, attributes, events, status } of await capture.spans()) {
      expect(JSON.stringify({ spanName, attributes, events, status })).not.toContain(PRIVATE_TEXT);
    }
    for (const { body, attributes } of await capture.logRecords()) expect(JSON.stringify({ body, attributes })).not.toContain(PRIVATE_TEXT);
    expect(JSON.stringify(await capture.metricPoints())).not.toContain(PRIVATE_TEXT);
  });

  it.each(REFUSED_CASES)("marks a refused call on the span, the metrics and an error record: scheduler.$name", async ({ name, refused, policyIds }) => {
    await expect(call(name, refused)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const [span] = await engineSpans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes["error.type"]).toBe("VALIDATION_ERROR");
    expect(span?.events.map((event) => event.name)).toEqual(["exception"]);
    // The policy of a scenario is not a policy of the engine, so it has no kind. A kind that the package does not know has the policy id _OTHER.
    const refusedPolicy = (refused as { policy?: { kind?: string } }).policy;
    const policyIdOfRefused = refusedPolicy?.kind === undefined ? policyIds : policyId({ kind: refusedPolicy.kind });
    const attributes = { "scheduler.procedure": `scheduler.${name}`, ...pointPolicyOf(policyIdOfRefused), "error.type": "VALIDATION_ERROR" };
    expect(await enginePoints()).toEqual([
      { name: "scheduler.call.duration", attributes, ...ONE_DURATION },
      { name: "scheduler.calls", attributes, ...ONE_CALL },
    ]);
    const records = await engineRecords();
    expect(records.map((record) => [record.severityText, record.body])).toEqual([["ERROR", `scheduler.${name} failed`]]);
    expect(records[0]?.attributes["exception.message"]).toBe(span?.status.message);
    expect(records[0]?.attributes["scheduler.policy"]).toEqual(span?.attributes["scheduler.policy"]);
    expect(records[0]?.spanContext?.spanId).toBe(span?.spanContext().spanId);
  });
});

describe("the policy id of a call", () => {
  it("is the kind of a known policy, with no value of its params", async () => {
    const [tickCase] = CASES;
    await call("tick", { ...tickCase?.input, policy: { kind: "multiqueue", params: { agingMs: 1000 } } });
    const [span] = await engineSpans();
    expect(span?.attributes["scheduler.policy"]).toBe("multiqueue");
  });

  it("is _OTHER for a kind that the package does not know, on each signal", async () => {
    const tableCase = CASES.find((each) => each.name === "table");
    await expect(call("table", tableCase?.refused ?? {})).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const [span] = await engineSpans();
    expect(span?.attributes["scheduler.policy"]).toEqual(["multiqueue", OTHER_POLICY]);
    const [record] = await engineRecords();
    expect(record?.attributes["scheduler.policy"]).toEqual(["multiqueue", OTHER_POLICY]);
  });

  it("gives _OTHER for a value with no text kind", () => {
    expect(policyId({ kind: "fifo" })).toBe("fifo");
    expect(policyId({ kind: "toString" })).toBe(OTHER_POLICY);
    expect(policyId({ kind: 7 } as unknown as { kind: string })).toBe(OTHER_POLICY);
    // The README names this id, and a query of the metrics uses it.
    expect(OTHER_POLICY).toBe("_OTHER");
  });
});

describe("the instruments of the metrics", () => {
  // Each test has a new meter provider, so it does not get the instruments that an earlier test made.
  const setProvider = (provider: Parameters<typeof metrics.setGlobalMeterProvider>[0]): void => {
    metrics.disable();
    metrics.setGlobalMeterProvider(provider);
  };
  let own = captureTelemetry();

  beforeEach(() => {
    own = captureTelemetry();
    setProvider(own.meterProvider);
  });

  afterEach(async () => {
    setProvider(capture.meterProvider);
    await own.shutdown();
  });

  it("have a unit, a text and buckets from 0.1 ms to 10 s, and the duration is in seconds", async () => {
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const result = observed({ path: ["scheduler", "test"], input: {}, output: () => ({}) }, () => {
      clock += 2500;
      return "done";
    });
    expect(result).toBe("done");
    const [duration, calls] = (await own.metricReader.collect()).resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics).sort((a, b) => a.descriptor.name.localeCompare(b.descriptor.name));
    expect(calls?.descriptor).toMatchObject({ name: "scheduler.calls", unit: "{call}", description: "The calls of the scheduler engine, by procedure and type of error" });
    expect(calls?.dataPoints.map((point) => point.value)).toEqual([1]);
    expect(duration?.descriptor).toMatchObject({ name: "scheduler.call.duration", unit: "s", description: "The time of one call of the scheduler engine, by procedure and type of error" });
    expect(duration?.dataPoints.map((point) => point.value)).toMatchObject([{ count: 1, sum: 2.5, buckets: { boundaries: [0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10] } }]);
  });

  it("are made one time for each meter provider", () => {
    const getMeter = vi.spyOn(own.meterProvider, "getMeter");
    const run = (): number => observed({ path: ["scheduler", "test"], input: {}, output: () => ({}) }, () => 1);
    run();
    run();
    expect(getMeter.mock.calls).toEqual([[SCHEDULER_SCOPE]]);
  });
});

describe("the error of an observed call", () => {
  const failing = (cause: unknown) => () =>
    observed({ path: ["scheduler", "test"], input: {}, output: () => ({}) }, () => {
      throw cause;
    });

  it.each([
    { title: "an error that is not a refusal of the engine", cause: new TypeError("a fault"), type: "TypeError", message: "a fault" },
    { title: "a thrown text", cause: "a text", type: "_OTHER", message: "a text" },
  ])("goes to the caller unchanged, with its type on each signal: $title", async ({ cause, type, message }) => {
    let thrown: unknown;
    try {
      failing(cause)();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(cause);
    const [span] = await engineSpans();
    expect(span?.attributes).toEqual({ "scheduler.procedure": "scheduler.test", "error.type": type });
    expect(span?.status).toEqual({ code: SpanStatusCode.ERROR, message });
    expect((await enginePoints()).map((point) => point.attributes["error.type"])).toEqual([type, type]);
    const [record] = await engineRecords();
    expect(record?.attributes).toMatchObject({ "scheduler.procedure": "scheduler.test", "error.type": type });
  });

  it("is a VALIDATION_ERROR with the message, the path and the cause for a refusal of the engine", () => {
    const cause = new RangeError("The capacity is not good.");
    expect(failing(cause)).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR", message: "The capacity is not good.", path: ["scheduler", "test"], cause }) as Error);
  });
});

describe("the counts of a call", () => {
  const machine = { capacity: { memory: 8 }, free: { memory: 8 }, roomMs: null, copyMs: 0 };
  const small = { ...machine, capacity: { memory: 1 }, free: { memory: 1 } };

  it.each([
    { title: "a job that stays at home", machines: [{ id: "one", ...machine }, { id: "two", ...small }], refused: 1, moved: 0, unplaced: 0 },
    { title: "a job that moves", machines: [{ id: "one", ...small }, { id: "two", ...machine }], refused: 1, moved: 1, unplaced: 0 },
    { title: "a job with no machine", machines: [{ id: "one", ...small }, { id: "two", ...small }], refused: 2, moved: 0, unplaced: 1 },
  ])("tell the machine of a job in scheduler.place: $title", async ({ machines, refused, moved, unplaced }) => {
    await call("place", { job: { home: "one", needs: { memory: 4 } }, machines });
    const [span] = await engineSpans();
    expect(span?.attributes).toMatchObject({ "scheduler.machines": 2, "scheduler.machines.room": 2 - refused, "scheduler.machines.refused": refused, "scheduler.jobs.moved": moved, "scheduler.jobs.unplaced": unplaced });
  });

  it("count the loans that a call gave, and the loans that ended", async () => {
    const minute = 60_000;
    const lease = (id: string, memory: number, rest: Partial<Job> = {}): Job => ({ id, queue: "q", size: 9 * minute, needs: { memory }, deps: [], priority: 0, affinity: null, since: 0, ...rest });
    const state: SchedulerState = {
      ...emptyState({ queues: [{ id: "q", share: 1 }], spill: null }, [{ id: "memory", capacity: 10 }]),
      waiting: [lease("guest", 4, { loanMs: 2 * minute })],
      running: [{ job: lease("owner", 8), start: 0 }],
      lendable: { memory: 6 },
    };
    const policy = { kind: "lease-queue", params: { loanMaxMs: 5 * minute } };
    const events: SchedulerEvent[] = [{ type: "tick", at: minute }, { type: "tick", at: 3 * minute }];
    await call("tick", { state, policy, now: minute });
    await call("replay", { state, policy, events });
    await call("replay", { state, policy, events: [events[0], { type: "end", at: 2 * minute, job: "owner" }, { type: "tick", at: 3 * minute }] });
    const loans = (await engineSpans()).map(({ attributes }) => ["given", "ended", "stopped"].map((name) => attributes[`scheduler.loans.${name}`]));
    // The first replay stops the guest at the end of its loan. In the second replay, the room of the owner lets the guest run on.
    expect(loans).toEqual([[1, 0, 0], [1, 1, 1], [1, 1, 0]]);
  });

  it("count the loans of a load, and the runs that they stopped", async () => {
    // A long job holds 8 of the 10 units and uses 2 of them. A short job needs 4 units for longer than its loan.
    const load: LoadInput = {
      resources: [{ id: "memory", capacity: 10 }],
      resource: "memory",
      tree: { queues: [{ id: "q", share: 1 }], spill: null },
      streams: [
        {
          id: "s",
          burstsPerHour: 40,
          kinds: [
            { id: "long", share: 1, durationMs: { law: 1_800_000 }, use: { law: 2 }, useOfLease: { law: 0.25 } },
            { id: "short", share: 3, durationMs: { law: 60_000 }, use: { law: 4 }, loanMs: 30_000 },
          ],
        },
      ],
      policy: { kind: "lease-queue", params: { loanMaxMs: 60_000 } },
      horizonMs: 8 * 3_600_000,
      seed: 5,
    };
    const result = (await call("load", load)) as LoadRun;
    const { given = 0, expired = 0, early = 0 } = result.score.loans ?? {};
    expect([given > 0, expired + early > 0]).toEqual([true, true]);
    const [span] = await engineSpans();
    expect(span?.attributes).toMatchObject({ "scheduler.loans.given": given, "scheduler.loans.stopped": expired + early });
  });

  it("do not count a clear with no warm session in scheduler.contextPlan", async () => {
    const input = CASES.find((each) => each.name === "contextPlan")?.input as { session?: unknown };
    const { session: _session, ...cold } = input;
    await call("contextPlan", cold);
    const [span] = await engineSpans();
    expect(span?.attributes["scheduler.context.policies"]).toBe(1);
  });

  it("count a group with no parent apart in scheduler.parents", async () => {
    const input = CASES.find((each) => each.name === "parents")?.input ?? {};
    await call("parents", { ...input, budget: 1 });
    const [span] = await engineSpans();
    expect(span?.attributes).toMatchObject({ "scheduler.groups": 1, "scheduler.groups.parent": 0 });
  });
});
