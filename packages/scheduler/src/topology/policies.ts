/**
 * The cost of each context policy for one item, and the rule that chooses the cheapest policy.
 * The closed form of a fresh worker against a live session is here too.
 *
 * - Each policy uses the one model of an episode of `episode.ts`.
 * - The cold-call ratios scale the calls of a policy that starts with a new context: a fresh worker, a clear and a fork.
 * - The weights are an input. So each function gives the cost in each unit.
 */
import type { ContextPolicy } from "./space.ts";
import { addCosts, compactionCycle, costParts, episodeCost, scaleCost, type ContextCap, type CostParts, type GrowthTerms, type TokenWeights } from "./episode.ts";

/** The terms of a fresh worker: its start context, the cached share of its first call, and its growth and output. */
export interface WorkerTerms extends GrowthTerms {
  /** The context of the first call of the worker `X0'`, in tokens. */
  readonly start: number;
  /** The share of the start context that is in the cache `h`, from 0 to 1. */
  readonly cached: number;
}

/** The cold-call ratios: the calls of a policy over the calls of a live session, for the same item. The default of each is 1. */
export interface ColdCalls {
  /** The ratio `κ` of a fresh worker. */
  readonly fresh?: number | undefined;
  /** The ratio `κ_clear` of a clear. */
  readonly clear?: number | undefined;
  /** The ratio `κ_fork` of a fork. */
  readonly fork?: number | undefined;
}

/** The terms of the context policies. */
export interface ContextTerms {
  /** The cap and the context after a compaction. The live session and the workers have the same cap. */
  readonly cap: ContextCap;
  /** The growth and the output of a live session. A head of the live growth applies only to a clear. */
  readonly live: GrowthTerms;
  readonly worker: WorkerTerms;
  /** A clear keeps the fixed part `F` in the cache, and the item part `L` is new. */
  readonly clear: { readonly fixed: number; readonly item: number };
  /** A fork starts from a warm parent of context `P`, and the item part `L` is new. The default growth is the growth of the worker. */
  readonly fork: { readonly parent: number; readonly item: number; readonly growth?: GrowthTerms | undefined };
  readonly coldCalls?: ColdCalls | undefined;
}

/** This function gives a cold-call ratio, with the default 1. */
function ratio(value: number | undefined, name: string): number {
  const result = value ?? 1;
  if (!(Number.isFinite(result) && result > 0)) throw new RangeError(`The cold-call ratio ${name} needs a finite number above 0.`);
  return result;
}

/** This function gives the growth terms with no head. */
function tail(growth: GrowthTerms): GrowthTerms {
  return { growth: growth.growth, output: growth.output };
}

/** This function gives the cost of continue: `C_live(n) = n·c_cyc`, the mean over the phase of the cycle. */
export function continueCost(calls: number, terms: ContextTerms, weights: TokenWeights): CostParts {
  if (!(Number.isFinite(calls) && calls >= 0)) throw new RangeError("The count of the calls needs a finite number of 0 or more.");
  return scaleCost(compactionCycle(terms.live, terms.cap, weights).call, calls);
}

/** This function gives the cost of continue from a known context `C` at the start of the item: `E(n; C, 1, g, O)`. */
export function continueFromCost(calls: number, context: number, terms: ContextTerms, weights: TokenWeights): CostParts {
  return episodeCost(calls, { context, cached: 1 }, tail(terms.live), terms.cap, weights).cost;
}

/** This function gives the cost of a clear: `C_clear(n) = E(κ_clear·n; F + L, F / (F + L), g, O)`. The prefix `F` stays in the cache. */
export function clearCost(calls: number, terms: ContextTerms, weights: TokenWeights): CostParts {
  const start = terms.clear.fixed + terms.clear.item;
  const cached = start === 0 ? 1 : terms.clear.fixed / start;
  return episodeCost(ratio(terms.coldCalls?.clear, "of a clear") * calls, { context: start, cached }, terms.live, terms.cap, weights).cost;
}

/** This function gives the cost of a fresh worker: `C_fresh(n) = E(κ·n; X0', h, g_f, O_f)`. */
export function freshCost(calls: number, terms: ContextTerms, weights: TokenWeights): CostParts {
  return episodeCost(ratio(terms.coldCalls?.fresh, "of a fresh worker") * calls, { context: terms.worker.start, cached: terms.worker.cached }, terms.worker, terms.cap, weights).cost;
}

/** This function gives the cost of a fork, with no keep-warm of the parent: `C_fork(n) = E(κ_fork·n; P + L, P / (P + L), g_f, O_f)`. */
export function forkCost(calls: number, terms: ContextTerms, weights: TokenWeights): CostParts {
  const start = terms.fork.parent + terms.fork.item;
  const cached = start === 0 ? 1 : terms.fork.parent / start;
  return episodeCost(ratio(terms.coldCalls?.fork, "of a fork") * calls, { context: start, cached }, terms.fork.growth ?? terms.worker, terms.cap, weights).cost;
}

/**
 * This function gives the cost of a resume after the cache of the session expired at the context `C_s`:
 * `C_resume(n) = (w_c − w_r)·C_s + n·c_cyc`. The write of the context is the start part.
 */
export function resumeCost(calls: number, context: number, terms: ContextTerms, weights: TokenWeights): CostParts {
  if (!(Number.isFinite(context) && context >= 0)) throw new RangeError("The context of a resume needs a finite number of 0 or more.");
  return addCosts(costParts({ start: (weights.write - weights.read) * context }), continueCost(calls, terms, weights));
}

/** This function gives the cost of one keep-warm call of a fork parent: one call that reads `P` and gives a short output, `w_r·P + w_o·O_k`. */
export function keepWarmCall(parent: number, output: number, weights: TokenWeights): number {
  return weights.read * parent + weights.output * output;
}

/** The options of `contextChoice`. */
export interface ContextChoiceOptions {
  /** The wait since the last call of the live session, in minutes. A wait longer than the cache life makes a resume. The default is 0. */
  readonly gapMinutes?: number | undefined;
  /** The cache life `τ`, in minutes. The default is 5. */
  readonly cacheLifeMinutes?: number | undefined;
  /** The context of the session at a resume. The default is the mean context of the cycle. */
  readonly resumeContext?: number | undefined;
  /** The share of the keep-warm of the fork parent that the item pays. The default is 0. */
  readonly keepWarm?: number | undefined;
  /** The policies that the choice can take. The default is each policy. The live policy, continue or resume, is always a candidate. */
  readonly policies?: readonly ContextPolicy[] | undefined;
}

/** The cost of each context policy for one item, and the choice of the rule. */
export interface ContextChoice {
  /** The live policy: `continue`, or `resume` after a wait longer than the cache life. */
  readonly live: "continue" | "resume";
  /** The total cost of each policy that is a candidate. */
  readonly costs: Readonly<Partial<Record<ContextPolicy, number>>>;
  /** The policy of the rule. */
  readonly choice: ContextPolicy;
}

/**
 * This function chooses the context policy of one item by the rule of section 5.1 of the model.
 *
 * - Continue in the live session when `C_live(n) < min(C_clear(κ_clear·n), C_fresh(κ·n), C_fork(κ_fork·n) + its share of the keep-warm)`.
 * - After a wait longer than the cache life, `C_resume(n)` takes the place of `C_live(n)`.
 * - Else the choice is the cheapest of the other policies. A tie goes to the first in the order clear, fresh, fork.
 *
 * @param calls - The calls of the item in a live session `n`.
 */
export function contextChoice(calls: number, terms: ContextTerms, weights: TokenWeights, options: ContextChoiceOptions = {}): ContextChoice {
  const life = options.cacheLifeMinutes ?? 5;
  const live = (options.gapMinutes ?? 0) > life ? "resume" : "continue";
  const allowed = new Set<ContextPolicy>(options.policies ?? ["continue", "clear", "fresh", "fork", "resume"]);
  const liveCost =
    live === "resume" ? resumeCost(calls, options.resumeContext ?? compactionCycle(terms.live, terms.cap, weights).meanContext, terms, weights).total : continueCost(calls, terms, weights).total;
  const costs: Partial<Record<ContextPolicy, number>> = { [live]: liveCost };
  if (allowed.has("clear")) costs.clear = clearCost(calls, terms, weights).total;
  if (allowed.has("fresh")) costs.fresh = freshCost(calls, terms, weights).total;
  if (allowed.has("fork")) costs.fork = forkCost(calls, terms, weights).total + (options.keepWarm ?? 0);
  let choice: ContextPolicy = live;
  let best = Number.POSITIVE_INFINITY;
  for (const policy of ["clear", "fresh", "fork"] as const) {
    const cost = costs[policy];
    if (cost !== undefined && cost < best) {
      best = cost;
      choice = policy;
    }
  }
  if (liveCost < best) choice = live;
  return { live, costs, choice };
}

/**
 * The closed form of a fresh worker against continue, before the first compaction of the worker, at `κ = 1`:
 * `Δ(n) = C_fresh(n) − C_live(n) = S' + d·(n − 1) + (w_r·g_f / 2)·(n − 1)·(n − 2)`.
 */
export interface FreshClosedForm {
  /** The excess of the first call `S' = c(X0', (1 − h)·X0') − c_cyc`. */
  readonly startExcess: number;
  /** The difference of the second call `d = c(X0' + g_f, g_f) − c_cyc`. */
  readonly secondCall: number;
  /** The curvature `w_r·g_f / 2`. */
  readonly curvature: number;
  /** The real roots of `Δ(n) = 0`, from low to high. A fresh worker is cheaper between two roots. */
  readonly roots: readonly number[];
  /** The calls of the worker before its first compaction. The form holds up to this count. */
  readonly validUpTo: number;
}

/**
 * This function gives the closed form of a fresh worker against continue (section 5.1 of the model).
 *
 * @throws RangeError when the worker has a head, because the form has one growth
 */
export function freshClosedForm(terms: ContextTerms, weights: TokenWeights): FreshClosedForm {
  if (terms.worker.head !== undefined) throw new RangeError("The closed form needs a worker with one growth and no head.");
  const cycle = compactionCycle(terms.live, terms.cap, weights).call.total;
  // The cycle of the worker checks its terms.
  compactionCycle(terms.worker, terms.cap, weights);
  const { start, cached, growth, output } = terms.worker;
  const call = (context: number, written: number): number => weights.read * (context - written) + weights.write * written + weights.output * output;
  const startExcess = call(start, (1 - cached) * start) - cycle;
  const secondCall = call(start + growth, growth) - cycle;
  const curvature = (weights.read * growth) / 2;
  // Δ(n) = a·n² + (d − 3a)·n + (2a − d + S').
  const a = curvature;
  const b = secondCall - 3 * a;
  const c = 2 * a - secondCall + startExcess;
  let roots: number[];
  if (a === 0) roots = b === 0 ? [] : [-c / b];
  else {
    const discriminant = b * b - 4 * a * c;
    if (discriminant < 0) roots = [];
    else {
      // The stable form: q = −(b + sign(b)·√disc) / 2, with the roots q / a and c / q. It has no loss of digits for a small a.
      const q = -(b + (b < 0 ? -1 : 1) * Math.sqrt(discriminant)) / 2;
      roots = (q === 0 ? [0, 0] : [q / a, c / q]).sort((x, y) => x - y);
    }
  }
  const validUpTo = start >= terms.cap.cap ? 0 : Math.ceil((terms.cap.cap - start) / growth);
  return { startExcess, secondCall, curvature, roots, validUpTo };
}

/** This function gives `Δ(n)` of a closed form. */
export function freshDelta(calls: number, form: FreshClosedForm): number {
  return form.startExcess + form.secondCall * (calls - 1) + form.curvature * (calls - 1) * (calls - 2);
}
