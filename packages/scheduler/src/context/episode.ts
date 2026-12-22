/**
 * The cost of one episode: the calls of one session on one job, from a start context, with a compaction cycle.
 *
 * - Each call reads its context and writes the new part of it. A cache read, a cache write and an output token each have a weight.
 * - The context grows by a fixed count of tokens at each call. At the maximum context, the session compacts to a smaller context.
 * - After the first compaction, each call costs the mean call of the compaction cycle.
 * - The weights are an input. The engine holds no price as a constant, because the unit of a meter can differ from the list price.
 */

/** The weight of each kind of token in the cost unit of the caller. */
export interface ContextWeights {
  /** The weight of one token that a call reads from the cache. */
  readonly read: number;
  /** The weight of one token that a call writes to the cache. */
  readonly write: number;
  /** The weight of one output token. */
  readonly output: number;
}

/**
 * The growth of the context at each call, in tokens. A number is the same growth at each call. A profile has a fast head:
 * the first `headCalls` steps grow by `head`, and the next steps grow by `tail`.
 */
export type ContextGrowth = number | { readonly head: number; readonly headCalls: number; readonly tail: number };

/** The compaction of a session: at `max` tokens, the session compacts to `after` tokens. */
export interface Compaction {
  readonly max: number;
  readonly after: number;
  /** The mean tokens that each call writes again after an expiry of the cache. The default is 0. */
  readonly expiry?: number | undefined;
}

/** The terms of the calls of one kind of session. */
export interface EpisodeTerms {
  readonly growth: ContextGrowth;
  /** The mean output tokens of one call. */
  readonly output: number;
  readonly compaction: Compaction;
}

/** The start of an episode: the context of the first call, and the share of that context that the cache holds. */
export interface EpisodeStart {
  readonly context: number;
  /** The cached share of the first context, from 0 to 1. */
  readonly cached: number;
}

/** The cost of the mean call of a compaction cycle, and its parts. */
export interface CycleCost {
  /** The mean context of one call of the cycle. */
  readonly context: number;
  /** The mean tokens that one call writes: the new context, its share of the compaction write, and the expiry writes. */
  readonly write: number;
  /** The calls of one cycle. */
  readonly calls: number;
  /** The cost of the mean call. */
  readonly cost: number;
}

/**
 * The model of the compaction in an episode.
 *
 * - `cycle`: from the first compaction, each call costs the mean call of the cycle. This mode gives the mean cost over the phase.
 * - `event`: each compaction is one event. It reads the maximum context and writes the context after the compaction.
 *   Then the context grows again from that point. This mode gives the cost of one job from a known context.
 */
export type CompactionMode = "cycle" | "event";

/** The largest count of calls of one episode. A larger count is an error of the input. */
export const MAX_EPISODE_CALLS = 1_000_000;

function finite(value: number, name: string, min = 0): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min) throw new RangeError(`The ${name} must be a finite number of ${min} or more.`);
}

/** This function checks the weights. It throws a `RangeError` for a weight that is not a finite number of 0 or more. */
export function checkWeights(weights: ContextWeights): void {
  finite(weights.read, "read weight");
  finite(weights.write, "write weight");
  finite(weights.output, "output weight");
}

function checkTerms(terms: EpisodeTerms): void {
  const { growth, compaction } = terms;
  if (typeof growth === "number") finite(growth, "growth");
  else {
    finite(growth.head, "head growth");
    finite(growth.tail, "tail growth");
    finite(growth.headCalls, "count of head calls");
  }
  finite(terms.output, "output of a call");
  finite(compaction.after, "context after a compaction");
  finite(compaction.max, "maximum context");
  finite(compaction.expiry ?? 0, "expiry write of a call");
  if (compaction.max <= compaction.after) throw new RangeError("The maximum context must be more than the context after a compaction.");
}

/** This function gives the growth of the step to the call `call` (2 or more): the head growth for the first steps, then the tail growth. */
function stepGrowth(growth: ContextGrowth, call: number): number {
  if (typeof growth === "number") return growth;
  return call - 1 <= growth.headCalls ? growth.head : growth.tail;
}

/** This function gives the growth of the calls of a compaction cycle: the tail growth of a profile. */
function cycleGrowth(growth: ContextGrowth): number {
  return typeof growth === "number" ? growth : growth.tail;
}

/** This function gives the cost of one call at the context `context` that writes `write` tokens and gives `output` tokens. */
export function callCost(context: number, write: number, output: number, weights: ContextWeights): number {
  return weights.read * (context - write) + weights.write * write + weights.output * output;
}

/**
 * This function gives the mean call of the compaction cycle of the terms. The context goes from `after` to `max`, and then the
 * session compacts. Each call writes its growth, its share of the compaction write `after`, and the expiry writes.
 *
 * @throws RangeError for a term that is not a finite number of 0 or more, or a maximum context that is not more than `after`.
 */
export function cycleCost(terms: EpisodeTerms, weights: ContextWeights): CycleCost {
  checkTerms(terms);
  checkWeights(weights);
  const { max, after, expiry = 0 } = terms.compaction;
  const growth = cycleGrowth(terms.growth);
  const context = (after + max) / 2;
  const write = growth + (growth * after) / (max - after) + expiry;
  const calls = growth === 0 ? Number.POSITIVE_INFINITY : (max - after) / growth;
  return { context, write, calls, cost: callCost(context, write, terms.output, weights) };
}

/**
 * This function gives the cost of an episode of `calls` calls.
 *
 * - The first call has the start context. It reads the cached share and writes the rest.
 * - Each next call grows the context and writes the growth. When the context gets to the maximum, the session compacts.
 * - In the mode `cycle` (the default), each call from the first compaction costs the mean call of the cycle.
 * - In the mode `event`, each compaction costs one read of the maximum context and one write of the context after it.
 * - A fraction of a call costs that fraction of the next call.
 *
 * @throws RangeError for a count of calls that is not a finite number from 0 to `MAX_EPISODE_CALLS`, or a bad term.
 */
export function episodeCost(calls: number, start: EpisodeStart, terms: EpisodeTerms, weights: ContextWeights, mode: CompactionMode = "cycle"): number {
  finite(calls, "count of calls");
  if (calls > MAX_EPISODE_CALLS) throw new RangeError(`The count of calls must be ${MAX_EPISODE_CALLS} or less.`);
  finite(start.context, "start context");
  finite(start.cached, "cached share");
  if (start.cached > 1) throw new RangeError("The cached share must be from 0 to 1.");
  if (mode !== "cycle" && mode !== "event") throw new RangeError("The compaction mode must be cycle or event.");
  const cycle = cycleCost(terms, weights);
  const { max, after } = terms.compaction;
  const compaction = weights.read * max + weights.write * after;
  const whole = Math.floor(calls);
  const part = calls - whole;
  let total = 0;
  let context = start.context;
  let compacted = false;
  const costOf = (call: number): number => {
    let write = call === 1 ? (1 - start.cached) * context : stepGrowth(terms.growth, call);
    if (call > 1 && !compacted) context += write;
    if (mode === "cycle") {
      if (context >= max) compacted = true;
      return compacted ? cycle.cost : callCost(context, write, terms.output, weights);
    }
    let event = 0;
    if (context >= max) {
      event = compaction;
      context = after;
      write = 0;
    }
    return event + callCost(context, write, terms.output, weights);
  };
  for (let call = 1; call <= whole; call += 1) total += costOf(call);
  if (part > 0) total += part * costOf(whole + 1);
  return total;
}
