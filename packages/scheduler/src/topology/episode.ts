/**
 * One model of an episode: the cost of the calls of one session or one worker on one item.
 *
 * - Each call reads its context from the cache, writes the new part of its context and gives its output.
 * - The context grows by a fixed count of tokens at each call. At the cap, the session compacts to a smaller context.
 * - After the first compaction, the session stays in the compaction cycle. Each call of the cycle has the mean cost of the cycle.
 * - The weights of the tokens are an input. The engine holds no weight as a constant. Thus one function gives the cost in each unit.
 */

/** The weights of the tokens in one unit of cost. Each weight is a finite number of 0 or more. */
export interface TokenWeights {
  /** The weight of one token that a call reads from the cache. */
  readonly read: number;
  /** The weight of one token that a call writes to the cache. */
  readonly write: number;
  /** The weight of one output token. */
  readonly output: number;
}

/** The cap of the context of a session and the context after a compaction, in tokens. */
export interface ContextCap {
  /** The context at which a session compacts, above `post`. */
  readonly cap: number;
  /** The context after a compaction, 0 or more. */
  readonly post: number;
  /** The mean write of old context in each call of the cycle, for example after the cache expires. The default is 0. */
  readonly expiry?: number | undefined;
  /** The output of the summary of one compaction. It goes only into the cost of one compaction as one event. The default is 0. */
  readonly summary?: number | undefined;
}

/** The growth of the context and the output of each call of an episode, in tokens. */
export interface GrowthTerms {
  /** The context that each call adds, above 0. */
  readonly growth: number;
  /** The output of each call, 0 or more. */
  readonly output: number;
  /** A faster growth for the first calls: each of the first `calls` calls adds `growth` tokens. Then each call adds the growth of the terms. */
  readonly head?: { readonly calls: number; readonly growth: number } | undefined;
}

/** The start of an episode. */
export interface EpisodeStart {
  /** The context of the first call, in tokens, 0 or more. */
  readonly context: number;
  /** The share of the context of the first call that is in the cache, from 0 to 1. The first call writes the other part. */
  readonly cached: number;
}

/**
 * The parts of a cost. The sum of the parts is the total.
 *
 * - `read`: the reads of the context from the cache.
 * - `write`: the writes of new context and of expired context.
 * - `start`: the write of the context of the first call that is not in the cache.
 * - `compaction`: the writes of the context after each compaction, spread over the calls of the cycle.
 * - `output`: the output of each call.
 * - `parent`: the calls of a parent session: its hours of work, its keep-warm calls and the results of its workers.
 * - `runner`: the runner of a headless worker.
 */
export interface CostParts {
  readonly read: number;
  readonly write: number;
  readonly start: number;
  readonly compaction: number;
  readonly output: number;
  readonly parent: number;
  readonly runner: number;
  readonly total: number;
}

/** The names of the parts of a cost, in order, without the total. */
export const COST_PARTS: readonly (keyof Omit<CostParts, "total">)[] = ["read", "write", "start", "compaction", "output", "parent", "runner"];

/** The parts of a cost of 0. */
export const NO_COST: CostParts = { read: 0, write: 0, start: 0, compaction: 0, output: 0, parent: 0, runner: 0, total: 0 };

/** This function gives the parts of a cost from some parts. The other parts are 0, and the total is the sum. */
export function costParts(parts: Partial<Omit<CostParts, "total">>): CostParts {
  const full = { ...NO_COST, ...parts };
  return { ...full, total: COST_PARTS.reduce((sum, key) => sum + full[key], 0) };
}

/** This function gives the sum of two costs, part by part. */
export function addCosts(a: CostParts, b: CostParts): CostParts {
  return costParts(Object.fromEntries(COST_PARTS.map((key) => [key, a[key] + b[key]])));
}

/** This function gives a cost times a factor, part by part. */
export function scaleCost(cost: CostParts, factor: number): CostParts {
  return costParts(Object.fromEntries(COST_PARTS.map((key) => [key, cost[key] * factor])));
}

/**
 * This function gives the cost of one call: `c(X, W) = w_r·(X − W) + w_c·W + w_o·O`.
 *
 * @param context - The context of the call `X`, in tokens.
 * @param written - The part of the context that the call writes `W`, in tokens.
 * @param output - The output of the call `O`, in tokens.
 */
export function callCost(context: number, written: number, output: number, weights: TokenWeights): number {
  return weights.read * (context - written) + weights.write * written + weights.output * output;
}

/** The compaction cycle of a session. */
export interface CompactionCycle {
  /** The calls of one cycle: `(cap − post) / growth`. */
  readonly calls: number;
  /** The mean context of a call of the cycle: `(post + cap) / 2`. */
  readonly meanContext: number;
  /** The mean write of a call of the cycle: the new context, the share of the compaction and the expiry. */
  readonly write: number;
  /** The mean cost of one call of the cycle `c_cyc`, with its parts. */
  readonly call: CostParts;
  /** The cost of one compaction as one event `K_cmp`: the write of `post`, the read of `cap` and the output of the summary. */
  readonly compaction: number;
}

/** This function throws a `RangeError` when a number is not finite or is below a floor. */
function need(value: number, name: string, floor: number, open = false): void {
  if (!Number.isFinite(value) || value < floor || (open && value === floor)) throw new RangeError(`The ${name} needs a finite number ${open ? "above" : "of"} ${floor}${open ? "" : " or more"}.`);
}

/** This function throws a `RangeError` when the weights are not good. */
export function checkWeights(weights: TokenWeights): void {
  need(weights.read, "read weight", 0);
  need(weights.write, "write weight", 0);
  need(weights.output, "output weight", 0);
}

/** This function throws a `RangeError` when a cap is not good. */
function checkCap(cap: ContextCap): void {
  need(cap.post, "context after a compaction", 0);
  need(cap.cap, "cap of the context", cap.post, true);
  need(cap.expiry ?? 0, "expiry write", 0);
  need(cap.summary ?? 0, "summary output", 0);
}

/**
 * This function gives the compaction cycle of a session with a growth and an output.
 *
 * - `W_cyc = g + g·post / (cap − post) + expiry`: the new context, the write of each compaction spread over the calls of the cycle, and the expiry.
 * - `c_cyc = w_r·(C̄ − W_cyc) + w_c·W_cyc + w_o·O`, with the mean context `C̄ = (post + cap) / 2`.
 * - `c_cyc` holds the write of each compaction. The cost `K_cmp` of one compaction is a separate fact, and no sum adds it again.
 *
 * @throws RangeError when a term is not a finite number in its range
 */
export function compactionCycle(growth: Pick<GrowthTerms, "growth" | "output">, cap: ContextCap, weights: TokenWeights): CompactionCycle {
  checkWeights(weights);
  checkCap(cap);
  need(growth.growth, "growth of the context", 0, true);
  need(growth.output, "output of a call", 0);
  const span = cap.cap - cap.post;
  const meanContext = (cap.post + cap.cap) / 2;
  const share = (growth.growth * cap.post) / span;
  const fresh = growth.growth + (cap.expiry ?? 0);
  const write = fresh + share;
  return {
    calls: span / growth.growth,
    meanContext,
    write,
    call: costParts({ read: weights.read * (meanContext - write), write: weights.write * fresh, compaction: weights.write * share, output: weights.output * growth.output }),
    compaction: weights.write * cap.post + weights.read * cap.cap + weights.output * (cap.summary ?? 0),
  };
}

/** The cost of an episode. */
export interface EpisodeCost {
  /** The calls of the episode. A fraction of a call costs that fraction of the next call. */
  readonly calls: number;
  /** The calls before the first compaction `m`, a whole number. */
  readonly beforeCap: number;
  readonly cost: CostParts;
}

/** The sums of a run of calls with a constant growth. */
interface Run {
  readonly calls: number;
  readonly context: number;
  readonly written: number;
}

/**
 * This function gives the sums of the first `count` calls of a run. The run starts at the context `start`, and each call adds `growth`.
 * The first call writes `first`, and each later call writes the growth of the call before it.
 */
function runSums(start: number, first: number, growth: number, count: number): Run {
  if (count <= 0) return { calls: 0, context: 0, written: 0 };
  return { calls: count, context: count * start + (growth * count * (count - 1)) / 2, written: first + (count - 1) * growth };
}

/** This function gives the count of the calls of a run with a context below the cap: the calls `j` with `start + (j − 1)·growth < cap`. */
function callsBelow(start: number, growth: number, cap: number, most: number): number {
  if (start >= cap) return 0;
  return Math.min(most, Math.ceil((cap - start) / growth));
}

/** This function gives the cost of a whole count of calls of an episode. */
function wholeEpisode(calls: number, start: EpisodeStart, growth: GrowthTerms, cap: ContextCap, weights: TokenWeights, cycle: CompactionCycle): EpisodeCost {
  const firstWrite = (1 - start.cached) * start.context;
  // The head is the first run: the first `head.calls` calls add the growth of the head. Thus the run has `head.calls + 1` calls with that step of context.
  const headCalls = growth.head === undefined ? 0 : Math.min(calls, growth.head.calls + 1);
  const headGrowth = growth.head?.growth ?? growth.growth;
  const head = runSums(start.context, firstWrite, headGrowth, callsBelow(start.context, headGrowth, cap.cap, headCalls));
  const headReachedCap = head.calls < headCalls;
  let tail: Run = { calls: 0, context: 0, written: 0 };
  if (!headReachedCap) {
    const tailStart = headCalls === 0 ? start.context : start.context + headCalls * headGrowth - headGrowth + growth.growth;
    // With no head, the tail is the whole episode, and its first call writes the start. Else the last call of the head adds the tail growth, and the first call of the tail writes it.
    const tailFirst = headCalls === 0 ? firstWrite : growth.growth;
    tail = runSums(tailStart, tailFirst, growth.growth, callsBelow(tailStart, growth.growth, cap.cap, calls - headCalls));
  }
  const beforeCap = head.calls + tail.calls;
  const context = head.context + tail.context;
  const written = head.written + tail.written;
  const startWrite = beforeCap > 0 ? firstWrite : 0;
  const before = costParts({
    read: weights.read * (context - written),
    start: weights.write * startWrite,
    write: weights.write * (written - startWrite),
    output: weights.output * growth.output * beforeCap,
  });
  return { calls, beforeCap, cost: addCosts(before, scaleCost(cycle.call, calls - beforeCap)) };
}

/**
 * This function gives the cost of an episode `E(n; X_s, h_s, g, O)` of section 1.2 of the model.
 *
 * - `m = min(n, ⌈(cap − X_s) / g⌉)` calls come before the first compaction.
 * - The `m` calls have the context `ΣX = m·X_s + g·m(m − 1)/2` and write `ΣW = (1 − h_s)·X_s + (m − 1)·g`.
 * - `E = w_r·(ΣX − ΣW) + w_c·ΣW + w_o·m·O + (n − m)·c_cyc(g, O)`.
 * - With a head, the first calls add the growth of the head, and the sums go over the two runs.
 * - A fraction of a call costs that fraction of the next call. So the cost of `n = k + f` calls is `E(k) + f·(E(k + 1) − E(k))`.
 *
 * @param calls - The calls of the episode, 0 or more.
 * @throws RangeError when a term is not a finite number in its range
 */
export function episodeCost(calls: number, start: EpisodeStart, growth: GrowthTerms, cap: ContextCap, weights: TokenWeights): EpisodeCost {
  need(calls, "count of the calls", 0);
  need(start.context, "start context", 0);
  if (!(Number.isFinite(start.cached) && start.cached >= 0 && start.cached <= 1)) throw new RangeError("The cached share of the start needs a number from 0 to 1.");
  if (growth.head !== undefined) {
    if (!(Number.isInteger(growth.head.calls) && growth.head.calls >= 0)) throw new RangeError("The calls of the head need a whole number of 0 or more.");
    need(growth.head.growth, "growth of the head", 0, true);
  }
  const cycle = compactionCycle(growth, cap, weights);
  const whole = Math.floor(calls);
  const low = wholeEpisode(whole, start, growth, cap, weights, cycle);
  const fraction = calls - whole;
  if (fraction === 0) return low;
  const high = wholeEpisode(whole + 1, start, growth, cap, weights, cycle);
  const step = scaleCost(addCosts(high.cost, scaleCost(low.cost, -1)), fraction);
  return { calls, beforeCap: low.beforeCap, cost: addCosts(low.cost, step) };
}

/**
 * This function gives the costs of the calls of an episode one by one, as a session makes them. The function is a check of
 * `episodeCost`: it sums the calls with no closed form.
 *
 * - Before the first compaction, each call has its own context and write.
 * - From the first call at the cap, each call has the mean cost of the cycle.
 */
export function episodeCalls(calls: number, start: EpisodeStart, growth: GrowthTerms, cap: ContextCap, weights: TokenWeights): number[] {
  const cycle = compactionCycle(growth, cap, weights);
  const costs: number[] = [];
  let context = start.context;
  let written = (1 - start.cached) * start.context;
  let capped = false;
  for (let call = 1; call <= calls; call += 1) {
    capped = capped || context >= cap.cap;
    if (capped) {
      costs.push(cycle.call.total);
      continue;
    }
    costs.push(callCost(context, written, growth.output, weights));
    const added = growth.head !== undefined && call <= growth.head.calls ? growth.head.growth : growth.growth;
    context += added;
    written = added;
  }
  return costs;
}
