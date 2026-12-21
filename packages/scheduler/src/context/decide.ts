/**
 * The context plan of one job: continue in a warm session, resume it, clear it, fork a warm parent, or start a fresh worker.
 *
 * - Each policy is one episode of the episode model, with its own start, growth and output.
 * - The rule takes the policy with the lowest cost. On a tie, the earlier policy of `CONTEXT_POLICIES` wins, because it keeps more state.
 * - The ratio of calls of a policy is the calls of the job with that policy over the calls with a warm session. Its default is 1.
 */
import { callCost, checkWeights, cycleCost, episodeCost, type CompactionMode, type ContextWeights, type EpisodeTerms } from "./episode.ts";

/** The context policies, in the order of the tie rule. */
export const CONTEXT_POLICIES = ["continue", "resume", "clear", "fork", "fresh"] as const;

/** One context policy. */
export type ContextPolicy = (typeof CONTEXT_POLICIES)[number];

/** The warm session that can take the job. */
export interface WarmSession {
  /** The context of the session at this time, in tokens. With no value, the cost of a continue is the mean call of the cycle. */
  readonly context?: number | undefined;
  /** The minutes since the last call of the session. The default is 0. */
  readonly idleMinutes?: number | undefined;
}

/** The terms of a clear: the session drops its context and keeps the cached fixed part. */
export interface ClearTerms {
  /** The fixed part of the start context: the system prompt, the tools and the instructions. */
  readonly fixed: number;
  /** The job part of the start context. */
  readonly job: number;
  /** The cached share of the start context. The default is `fixed / (fixed + job)`. */
  readonly cached?: number | undefined;
  /** The ratio of calls of a clear. The default is 1. */
  readonly callRatio?: number | undefined;
}

/** The terms of a fresh worker. */
export interface FreshTerms {
  /** The start context of the worker. */
  readonly context: number;
  /** The cached share of the start context. */
  readonly cached: number;
  /** The terms of the calls of the worker. The default is the terms of the warm session. */
  readonly terms?: EpisodeTerms | undefined;
  /** The ratio of calls of a fresh worker. The default is 1. */
  readonly callRatio?: number | undefined;
}

/** The terms of a fork of a warm parent. */
export interface ForkTerms {
  /** The context of the parent. The fork reads it from the cache. */
  readonly parent: number;
  /** The job part of the start context. */
  readonly job: number;
  /** The terms of the calls of the fork. The default is the terms of the warm session. */
  readonly terms?: EpisodeTerms | undefined;
  /** The ratio of calls of a fork. The default is 1. */
  readonly callRatio?: number | undefined;
  /** The share of this job of the cost that keeps the parent warm, in the cost unit. The default is 0. */
  readonly keepWarm?: number | undefined;
}

/** The input of the context plan of one job. */
export interface ContextPlanInput {
  /** The calls of the job with a warm session. */
  readonly calls: number;
  readonly weights: ContextWeights;
  /** The terms of the calls of a warm session. */
  readonly live: EpisodeTerms;
  /** The life of the cache, in minutes. After a longer wait, the warm session pays one write of its context. */
  readonly cacheLifeMinutes: number;
  /** The warm session. With no session, the plan has no continue, resume or clear. */
  readonly session?: WarmSession | undefined;
  readonly clear?: ClearTerms | undefined;
  readonly fresh?: FreshTerms | undefined;
  readonly fork?: ForkTerms | undefined;
  /**
   * The model of the compaction in each episode. The default is `cycle`, the mean over the phase. The mode `event` gives the
   * cost of one job from the known context of the session. Without a known context, a continue costs the mean call of the cycle.
   */
  readonly compaction?: CompactionMode | undefined;
}

/** The cost of one policy for the job. */
export interface PolicyCost {
  readonly policy: ContextPolicy;
  /** The cost in the unit of the weights. */
  readonly cost: number;
  /** The cost over the cost of the warm policy. It is `null` with no warm session, or when the warm policy costs 0. */
  readonly ratio: number | null;
}

/** The context plan of one job. */
export interface ContextPlan {
  /** The policy with the lowest cost. */
  readonly choice: ContextPolicy;
  /** The warm policy: `continue` in the cache life, `resume` after it, or `null` with no session. */
  readonly warm: "continue" | "resume" | null;
  /** The cost of each policy of the input, in the order of the tie rule. */
  readonly costs: readonly PolicyCost[];
  /** The cost of the next policy less the cost of the choice: the margin of the choice. With one policy, the margin is 0. */
  readonly margin: number;
}

function ratioOf(value: number | undefined, name: string): number {
  const ratio = value ?? 1;
  if (!Number.isFinite(ratio) || ratio < 0) throw new RangeError(`The ${name} must be a finite number of 0 or more.`);
  return ratio;
}

function share(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError(`The ${name} must be a number from 0 to 1.`);
  return value;
}

/** This function gives the cost of the warm policy: a continue in the cache life, else a resume that writes the context again. */
function warmCost(input: ContextPlanInput, session: WarmSession): { readonly policy: "continue" | "resume"; readonly cost: number } {
  const idle = session.idleMinutes ?? 0;
  if (!Number.isFinite(idle) || idle < 0) throw new RangeError("The idle minutes must be a finite number of 0 or more.");
  const expired = idle > input.cacheLifeMinutes;
  const policy = expired ? "resume" : "continue";
  if (session.context === undefined) {
    const cycle = cycleCost(input.live, input.weights);
    const rewrite = expired ? (input.weights.write - input.weights.read) * cycle.context : 0;
    return { policy, cost: rewrite + input.calls * cycle.cost };
  }
  return { policy, cost: episodeCost(input.calls, { context: session.context, cached: expired ? 0 : 1 }, input.live, input.weights, input.compaction) };
}

/**
 * This function gives the context plan of one job: the cost of each policy of the input and the policy with the lowest cost.
 *
 * - The warm policy is a continue, or a resume after a wait longer than the cache life.
 * - The cost of the warm policy is the mean call of the cycle for each call. With a known context, it is the episode from that context.
 * - A clear starts at the fixed part and the job part, with the growth and the output of the warm session.
 * - A fork reads the context of the parent from the cache, and adds its share of the keep-warm cost.
 *
 * @throws RangeError for an input with no policy, or a term that is not in its range.
 */
export function contextPlan(input: ContextPlanInput): ContextPlan {
  const calls = input.calls;
  if (!Number.isFinite(calls) || calls < 0) throw new RangeError("The count of calls must be a finite number of 0 or more.");
  if (!Number.isFinite(input.cacheLifeMinutes) || input.cacheLifeMinutes < 0) throw new RangeError("The cache life must be a finite number of 0 or more.");
  checkWeights(input.weights);
  const costs = new Map<ContextPolicy, number>();
  let warm: ContextPlan["warm"] = null;
  if (input.session !== undefined) {
    const result = warmCost(input, input.session);
    warm = result.policy;
    costs.set(result.policy, result.cost);
    if (input.clear !== undefined) {
      const { fixed, job } = input.clear;
      const context = fixed + job;
      const cached = share(input.clear.cached ?? (context === 0 ? 1 : fixed / context), "cached share of a clear");
      costs.set("clear", episodeCost(ratioOf(input.clear.callRatio, "ratio of calls of a clear") * calls, { context, cached }, input.live, input.weights, input.compaction));
    }
  }
  if (input.fork !== undefined) {
    const { parent, job } = input.fork;
    const context = parent + job;
    const keepWarm = input.fork.keepWarm ?? 0;
    if (!Number.isFinite(keepWarm) || keepWarm < 0) throw new RangeError("The keep-warm cost must be a finite number of 0 or more.");
    const cached = context === 0 ? 1 : parent / context;
    const ratio = ratioOf(input.fork.callRatio, "ratio of calls of a fork");
    costs.set("fork", episodeCost(ratio * calls, { context, cached }, input.fork.terms ?? input.live, input.weights, input.compaction) + keepWarm);
  }
  if (input.fresh !== undefined) {
    const { context } = input.fresh;
    const cached = share(input.fresh.cached, "cached share of a fresh worker");
    const ratio = ratioOf(input.fresh.callRatio, "ratio of calls of a fresh worker");
    costs.set("fresh", episodeCost(ratio * calls, { context, cached }, input.fresh.terms ?? input.live, input.weights, input.compaction));
  }
  if (costs.size === 0) throw new RangeError("The input must give a warm session, a fork or a fresh worker.");
  const base = warm === null ? null : (costs.get(warm) ?? null);
  const ordered = CONTEXT_POLICIES.filter((policy) => costs.has(policy)).map(
    (policy): PolicyCost => {
      const cost = costs.get(policy) ?? 0;
      return { policy, cost, ratio: base === null || base === 0 ? null : cost / base };
    },
  );
  const ranked = [...ordered].sort((a, b) => a.cost - b.cost || CONTEXT_POLICIES.indexOf(a.policy) - CONTEXT_POLICIES.indexOf(b.policy));
  const [best, next] = ranked;
  return { choice: (best as PolicyCost).policy, warm, costs: ordered, margin: next === undefined ? 0 : next.cost - (best as PolicyCost).cost };
}

/** The context plan of one job in each unit of the input, and the sign of agreement of the units. */
export interface UnitPlans {
  readonly plans: Readonly<Record<string, ContextPlan>>;
  /** It is `true` when each unit gives the same choice. */
  readonly agreed: boolean;
}

/**
 * This function gives the context plan in each unit. Until a meter tells its weights, a decision names its result in each unit,
 * because the unit can change the sign of a gain.
 *
 * @throws RangeError for no unit, or for an input that `contextPlan` refuses.
 */
export function contextPlanByUnit(input: Omit<ContextPlanInput, "weights">, units: Readonly<Record<string, ContextWeights>>): UnitPlans {
  const names = Object.keys(units);
  if (names.length === 0) throw new RangeError("The input must give one unit or more.");
  const plans: Record<string, ContextPlan> = {};
  for (const name of names) plans[name] = contextPlan({ ...input, weights: units[name] as ContextWeights });
  const choices = new Set(Object.values(plans).map((plan) => plan.choice));
  return { plans, agreed: choices.size === 1 };
}

/** The terms of the closed form of a fresh worker against the mean call of a warm session, before the first compaction of the worker. */
export interface FreshClosedForm {
  /** The excess of the first call of the worker over the mean warm call. */
  readonly first: number;
  /** The difference of the second call. */
  readonly second: number;
  /** The coefficient of the quadratic term: half of the read weight times the growth of the worker. */
  readonly quadratic: number;
  /** The roots of the difference, in calls, in increasing order. The worker is cheaper between them. With no real root, the list is empty. */
  readonly roots: readonly number[];
}

/**
 * This function gives the closed form of the difference between a fresh worker and a continue, at a ratio of calls of 1:
 * `Δ(n) = first + second·(n − 1) + quadratic·(n − 1)·(n − 2)`. It holds only before the first compaction of the worker,
 * and only for a worker with one growth at each call.
 *
 * @throws RangeError when the growth of the worker is a profile with a head.
 */
export function freshClosedForm(fresh: FreshTerms, live: EpisodeTerms, weights: ContextWeights): FreshClosedForm {
  const terms = fresh.terms ?? live;
  if (typeof terms.growth !== "number") throw new RangeError("The closed form needs one growth at each call.");
  const growth = terms.growth;
  const mean = cycleCost(live, weights).cost;
  const first = callCost(fresh.context, (1 - share(fresh.cached, "cached share of a fresh worker")) * fresh.context, terms.output, weights) - mean;
  const second = callCost(fresh.context + growth, growth, terms.output, weights) - mean;
  const quadratic = (weights.read * growth) / 2;
  // In m = n − 1: quadratic·m² + (second − quadratic)·m + first = 0.
  const a = quadratic;
  const b = second - quadratic;
  const c = first;
  let roots: number[] = [];
  if (a === 0) roots = b === 0 ? [] : [1 - c / b];
  else {
    const discriminant = b * b - 4 * a * c;
    if (discriminant >= 0) {
      const root = Math.sqrt(discriminant);
      roots = [(-b - root) / (2 * a) + 1, (-b + root) / (2 * a) + 1];
    }
  }
  return { first, second, quadratic, roots: roots.sort((x, y) => x - y) };
}
