/**
 * The telemetry of the procedures: for each call one span, one point of the count, one point of the duration and one log record.
 *
 * - The span and the metrics go through `@opentelemetry/api`, and the log records go through `@mark1russell7/otel-ts`. The host
 *   registers the providers. With no provider, each signal is a no-op.
 * - The rate and the errors come from the counter: a failed call has the attribute `error.type`. The histogram gives the duration.
 * - The attributes of a metric are the procedure, the policy of a call with one policy, and the type of the error. The counts of the call
 *   go to the span and the log record.
 * - The policy id is the kind of a policy of the package, or `_OTHER`. Thus a kind from the input that the package does not know does not
 *   go to a signal, and the metrics keep a low cardinality.
 * - A good call writes no text of its input. The record of an error has the message of the engine, and that message can name an id.
 */
import { diagnostics } from "@mark1russell7/otel-ts/log";
import { metrics, SpanStatusCode, trace, type Counter, type Histogram, type MeterProvider } from "@opentelemetry/api";
import { POLICIES, type PolicySpec } from "@mark1russell7/scheduler";
import { InvocationError } from "@procedures/client/browser";

/** The name of the tracer, the meter and the logger of the procedures. */
export const SCHEDULER_SCOPE = "@procedures/scheduler";

/** The names of the metrics of the procedures. */
export const SCHEDULER_METRICS: { readonly calls: string; readonly duration: string } = {
  calls: "scheduler.calls",
  duration: "scheduler.call.duration",
};

/** The attribute with the name of the procedure, on each signal. */
export const PROCEDURE_ATTRIBUTE = "scheduler.procedure";

/** The attribute with the policy id of the call. A call with a list of policies has the list of their ids on its span and its log record. */
export const POLICY_ATTRIBUTE = "scheduler.policy";

/** The policy id of a kind that the package does not know. */
export const OTHER_POLICY = "_OTHER";

/** This function gives the policy id of a policy for the telemetry. A kind of the package is its own id. Each other value gives `_OTHER`. */
export function policyId(policy: PolicySpec): string {
  const kind: unknown = policy.kind;
  return typeof kind === "string" && POLICIES.has(kind) ? kind : OTHER_POLICY;
}

/** The limits of the duration buckets, in seconds: from 0.1 ms for one tick to 10 s for a long replay. */
const DURATION_BUCKETS = [0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10];

interface Instruments {
  readonly calls: Counter;
  readonly duration: Histogram;
}

let cache: { readonly provider: MeterProvider; readonly instruments: Instruments } | undefined;

/** This function gives the instruments of the global meter provider. A new provider gets new instruments. */
function instrumentsNow(): Instruments {
  const provider = metrics.getMeterProvider();
  if (cache?.provider === provider) return cache.instruments;
  const meter = provider.getMeter(SCHEDULER_SCOPE);
  const instruments = {
    calls: meter.createCounter(SCHEDULER_METRICS.calls, { unit: "{call}", description: "The calls of the scheduler engine, by procedure and type of error" }),
    duration: meter.createHistogram(SCHEDULER_METRICS.duration, {
      unit: "s",
      description: "The time of one call of the scheduler engine, by procedure and type of error",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }),
  };
  cache = { provider, instruments };
  return instruments;
}

const records = diagnostics(SCHEDULER_SCOPE);

/** This function gives the low-cardinality type of an error: its code for an `InvocationError`, or its name. */
function errorType(error: unknown): string {
  if (error instanceof InvocationError) return error.code;
  return error instanceof Error ? error.name : "_OTHER";
}

/** This function gives the error of a call. The engine refuses a bad input with a `RangeError`, so that error gets the code `VALIDATION_ERROR`. */
function callError(error: unknown, path: readonly string[]): unknown {
  if (!(error instanceof RangeError)) return error;
  const refusal = new InvocationError("VALIDATION_ERROR", error.message, [...path]);
  refusal.cause = error;
  return refusal;
}

/** The counts of a call for the span and the log record. */
export type Counts = Readonly<Record<string, number>>;

/** The description of one observed call. */
export interface ObservedCall<T> {
  /** The path of the procedure. */
  readonly path: readonly string[];
  /** The counts of the input. */
  readonly input: Counts;
  /** This function gives the counts of the result. */
  readonly output: (result: T) => Counts;
  /** The policy of the call, or the policies of the rows of a table. A call with no policy has no policy id. */
  readonly policy?: PolicySpec | readonly PolicySpec[] | undefined;
}

/** This function gives the attributes of the policy of a call for each signal: the span and the log record, and the metric points. */
function policyAttributes(policy: ObservedCall<unknown>["policy"]): { readonly signal: Readonly<Record<string, string | string[]>>; readonly point: Readonly<Record<string, string>> } {
  if (policy === undefined) return { signal: {}, point: {} };
  if (Array.isArray(policy)) return { signal: { [POLICY_ATTRIBUTE]: policy.map(policyId) }, point: {} };
  const id = policyId(policy as PolicySpec);
  return { signal: { [POLICY_ATTRIBUTE]: id }, point: { [POLICY_ATTRIBUTE]: id } };
}

/**
 * This function starts the engine in an active span and records the metrics and the log record of the call.
 *
 * @throws InvocationError with the code `VALIDATION_ERROR` when the engine refuses the input. Each other error goes to the caller unchanged.
 */
export function observed<T>(call: ObservedCall<T>, run: () => T): T {
  const procedure = call.path.join(".");
  const started = performance.now();
  const policy = policyAttributes(call.policy);
  const attributes = { [PROCEDURE_ATTRIBUTE]: procedure, ...policy.signal, ...call.input };
  return trace.getTracer(SCHEDULER_SCOPE).startActiveSpan(`${procedure} engine`, { attributes }, (span) => {
    let point: Readonly<Record<string, string>> = { [PROCEDURE_ATTRIBUTE]: procedure, ...policy.point };
    try {
      const result = run();
      const counts = call.output(result);
      span.setAttributes(counts);
      records.info(`${procedure} is complete`, { ...attributes, ...counts });
      return result;
    } catch (cause) {
      const error = callError(cause, call.path);
      const type = errorType(error);
      point = { ...point, "error.type": type };
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
      span.setAttribute("error.type", type);
      records.error(`${procedure} failed`, error, { ...attributes, "error.type": type });
      throw error;
    } finally {
      const { calls, duration } = instrumentsNow();
      calls.add(1, point);
      duration.record((performance.now() - started) / 1000, point);
      span.end();
    }
  });
}
