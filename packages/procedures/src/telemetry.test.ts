/** The tests of the telemetry: each call gives one span, the metrics and one log record. A good call writes no text of its input. */
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { context, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { Client, createRegistry, LocalTransport, pathToMethod } from "@procedures/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CASES, PRIVATE_TEXT } from "../test/support.ts";
import { schedulerModule, SCHEDULER_METRICS, SCHEDULER_SCOPE } from "./index.ts";

const capture = captureTelemetry();
const client = new Client({ transport: new LocalTransport({ registry: createRegistry(schedulerModule) }) });
let unregister: () => void = () => undefined;

const call = (name: string, input: object): Promise<unknown> => client.call(pathToMethod(["scheduler", name]), input);
const engineSpans = async () => (await capture.spans()).filter((span) => span.instrumentationScope.name === SCHEDULER_SCOPE);
const engineRecords = async () => (await capture.logRecords()).filter((record) => record.instrumentationScope.name === SCHEDULER_SCOPE);
/** This function gives the points of the metrics of the package, in the order of their names. */
const enginePoints = async () => {
  const names = Object.values(SCHEDULER_METRICS);
  return (await capture.metricPoints()).filter((point) => names.includes(point.name)).sort((a, b) => a.name.localeCompare(b.name));
};

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  unregister = capture.register();
});

beforeEach(() => capture.reset());

afterAll(async () => {
  unregister();
  await capture.shutdown();
  context.disable();
});

describe("the telemetry of a call", () => {
  it.each(CASES)("gives one span inside the span of the call, with the counts: scheduler.$name", async ({ name, input, counts }) => {
    await call(name, input);
    const spans = await engineSpans();
    expect(spans.map((span) => span.name)).toEqual([`scheduler.${name} engine`]);
    const [span] = spans;
    expect(span?.kind).toBe(SpanKind.INTERNAL);
    expect(span?.attributes).toEqual({ "scheduler.procedure": `scheduler.${name}`, ...counts });
    const parent = (await capture.spans()).find((each) => each.name === `scheduler.${name}` && each.kind === SpanKind.CLIENT);
    expect(span?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(span?.spanContext().traceId).toBe(parent?.spanContext().traceId);
  });

  it.each(CASES)("gives one point of the count and one of the duration: scheduler.$name", async ({ name, input }) => {
    await call(name, input);
    const attributes = { "scheduler.procedure": `scheduler.${name}` };
    expect(await enginePoints()).toEqual([
      { name: "scheduler.call.duration", attributes },
      { name: "scheduler.calls", attributes },
    ]);
  });

  it.each(CASES)("gives one log record in the trace of the span: scheduler.$name", async ({ name, input, counts }) => {
    await call(name, input);
    const records = await engineRecords();
    expect(records.map((record) => [record.severityText, record.body])).toEqual([["INFO", `scheduler.${name} is complete`]]);
    expect(records[0]?.attributes).toEqual({ "scheduler.procedure": `scheduler.${name}`, ...counts });
    const [span] = await engineSpans();
    expect(records[0]?.spanContext).toMatchObject({ traceId: span?.spanContext().traceId, spanId: span?.spanContext().spanId });
  });

  it.each(CASES)("writes no text of the input of a good call: scheduler.$name", async ({ name, input }) => {
    expect(JSON.stringify(input)).toContain(PRIVATE_TEXT);
    await call(name, input);
    for (const { name: spanName, attributes, events, status } of await capture.spans()) {
      expect(JSON.stringify({ spanName, attributes, events, status })).not.toContain(PRIVATE_TEXT);
    }
    for (const { body, attributes } of await capture.logRecords()) expect(JSON.stringify({ body, attributes })).not.toContain(PRIVATE_TEXT);
    expect(JSON.stringify(await capture.metricPoints())).not.toContain(PRIVATE_TEXT);
  });

  it.each(CASES)("marks a refused call on the span, the metrics and an error record: scheduler.$name", async ({ name, refused }) => {
    await expect(call(name, refused)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const [span] = await engineSpans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes["error.type"]).toBe("VALIDATION_ERROR");
    expect(span?.events.map((event) => event.name)).toEqual(["exception"]);
    const attributes = { "scheduler.procedure": `scheduler.${name}`, "error.type": "VALIDATION_ERROR" };
    expect(await enginePoints()).toEqual([
      { name: "scheduler.call.duration", attributes },
      { name: "scheduler.calls", attributes },
    ]);
    const records = await engineRecords();
    expect(records.map((record) => [record.severityText, record.body])).toEqual([["ERROR", `scheduler.${name} failed`]]);
    expect(records[0]?.attributes["exception.message"]).toBe(span?.status.message);
    expect(records[0]?.spanContext?.spanId).toBe(span?.spanContext().spanId);
  });
});
