/**
 * Policies as data. A policy is a record with a kind and params. A registry gives the pure function of each kind,
 * and the ranges of its params are a strategy space of `@mark1russell7/strategy-space`.
 */
import {
  STRATEGY_SPACE_SCHEMA,
  paramActive,
  paramProblem,
  type ParamValue,
  type SpaceParam,
  type StrategyConfig,
  type StrategySpace,
} from "@mark1russell7/strategy-space";
import type { PickTier } from "./multiqueue/kernel.ts";
import type { EndedJob, Job, QueueTree, Resource, RunningJob } from "./model.ts";

/** The values of the params of a policy, by the name of each param. */
export type PolicyParams = Readonly<Record<string, ParamValue>>;

/** A policy as data: the kind of the policy and the values of its params. A param with no value gets its default. */
export interface PolicySpec {
  readonly kind: string;
  readonly params?: PolicyParams | undefined;
}

/** The facts of one level of the tree at the time of a pick. */
export interface PickLevel {
  /** The id of the queue that got the pick on this level. */
  readonly queue: string;
  /** The target of the queue: its part of the workers, with the pick. */
  readonly target: number;
  /** The load of the queue before the pick. */
  readonly load: number;
  /** The aging of the queue, from 0 to 1. */
  readonly aging: number;
  /** The rule that gave the pick on this level, when it is not the shares: `urgent` or `overdue`. */
  readonly tier?: Exclude<PickTier, "share"> | undefined;
}

/** The facts that a policy reads for one pick. The view is plain data, and a policy does not change it. */
export interface PolicyView {
  /** The time of the tick, in milliseconds. */
  readonly now: number;
  readonly tree: QueueTree;
  /**
   * The jobs that can start at the time of the tick, in the order of the state. Each dependency of such a job is complete, and its needs
   * fit in the free amounts. The `since` of a job with dependencies is not before the end of its last dependency.
   */
  readonly ready: readonly Job[];
  /** The jobs that run, with the earlier picks of this tick. */
  readonly running: readonly RunningJob[];
  readonly ended: readonly EndedJob[];
  readonly resources: readonly Resource[];
  /** The free amount of each resource: its capacity less the needs of the running jobs, and not below 0. */
  readonly free: Readonly<Record<string, number>>;
  /** The affinity keys that are warm. */
  readonly warm: readonly string[];
  /** The seed of this pick. A policy that draws makes its generator from this value, so a replay gives the same draws. */
  readonly seed: number;
  /**
   * The jobs that cannot start at the time of the tick, in the order of the state. Each dependency of such a job is complete,
   * and its parent runs. But a resource is short, the start breaks the safe order, or the reservation holds the job back.
   * A backfill policy reads them. The tick gives this list. A view from another source can leave it out.
   */
  readonly blocked?: readonly Job[] | undefined;
  /**
   * The ids of the waiting jobs that a running job waits for. They are the nested jobs of the running trees, and each job
   * that they wait for. A policy that holds jobs back does not hold these jobs, so each running tree can end.
   */
  readonly needed?: readonly string[] | undefined;
  /** The room that the running jobs hold and do not use, by resource. The view has it only when the state has it. */
  readonly lendable?: Readonly<Record<string, number>> | undefined;
  /**
   * The ids of the jobs of `blocked` that can start with a loan at the time of the tick. Such a job has a `loanMs`, and its needs fit in the
   * free amounts with the room to lend. The view has the list only when the state has room to lend.
   */
  readonly loans?: readonly string[] | undefined;
}

/** The choice of a policy: one job of the list `ready`, or one job of the list `loans` with its loan. */
export interface PolicyChoice {
  /** The id of the job. */
  readonly job: string;
  /** The facts of each level of the tree, from the top level to the queue of the job. A policy can leave them out. */
  readonly levels?: readonly PickLevel[] | undefined;
  /**
   * The amounts that the job borrows, or no value for a start with no loan. Only a job of the list `loans` of the view can borrow.
   * The amounts have each part of the needs that is above the free amounts, and they fit in the room to lend.
   */
  readonly loan?: Readonly<Record<string, number>> | undefined;
}

/** The definition of one kind of policy. */
export interface PolicyDefinition {
  readonly kind: string;
  /** The params of the policy, with the range and the default of each. */
  readonly params: readonly SpaceParam[];
  /**
   * This function gives the next job to start, or `null` to start no more jobs in this tick.
   * It is pure: it reads only the view and the params. It has no clock, and it draws only from the seed of the view.
   */
  readonly next: (view: PolicyView, params: PolicyParams) => PolicyChoice | null;
  /**
   * This function gives the time for which the policy reads an ended record after its end, in milliseconds. A prune of the old records reads it.
   * The value 0 is for a policy that reads only the records of the jobs that wait or run. A policy with no such function reads each record for all time.
   */
  readonly historyMs?: ((params: PolicyParams) => number) | undefined;
}

/** The definitions of the policies, by their kinds. */
export type PolicyRegistry = ReadonlyMap<string, PolicyDefinition>;

/** A policy with its definition and the value of each active param. */
export interface ResolvedPolicy {
  readonly definition: PolicyDefinition;
  readonly params: PolicyParams;
}

/** The name of the strategy space of the policies. A config of the space names it. */
export const POLICY_SPACE = "scheduler-policy";

/** The name of the one stage of the strategy space of the policies. Each option of the stage is one kind of policy. */
export const POLICY_STAGE = "policy";

/**
 * This function makes a registry from definitions.
 *
 * @throws RangeError when two definitions have the same kind
 */
export function policyRegistry(definitions: readonly PolicyDefinition[]): PolicyRegistry {
  const registry = new Map<string, PolicyDefinition>();
  for (const definition of definitions) {
    if (registry.has(definition.kind)) throw new RangeError(`The policy kind ${definition.kind} is in the list two times.`);
    registry.set(definition.kind, definition);
  }
  return registry;
}

/** This function examines a policy. It gives the problems, and the resolved policy when it found no problem. */
function examine(policy: PolicySpec, registry: PolicyRegistry): { readonly problems: string[]; readonly resolved: ResolvedPolicy | undefined } {
  const definition = registry.get(policy.kind);
  if (definition === undefined) return { problems: [`The policy kind ${String(policy.kind)} is not in the registry.`], resolved: undefined };
  const given = policy.params ?? {};
  const problems: string[] = [];
  const names = new Set(definition.params.map((param) => param.name));
  for (const key of Object.keys(given)) {
    if (!names.has(key)) problems.push(`The policy ${definition.kind} has no param ${key}.`);
  }
  // The params go in their order, because the condition of a param reads the values of the params before it.
  const values: Record<string, ParamValue> = {};
  for (const param of definition.params) {
    const has = Object.hasOwn(given, param.name);
    if (!paramActive(param, values)) {
      if (has) problems.push(`The policy ${definition.kind} sets the param ${param.name}, which is not active.`);
      continue;
    }
    const value = has ? given[param.name] : param.default;
    const problem = paramProblem(param, value);
    if (problem !== undefined || value === undefined) problems.push(`The param ${param.name} of the policy ${definition.kind} is not in its range: ${problem ?? "no value"}.`);
    else values[param.name] = value;
  }
  return { problems, resolved: problems.length === 0 ? { definition, params: values } : undefined };
}

/**
 * This function gives the problems of a policy. An empty list tells that the policy is good.
 * It finds an unknown kind, an unknown param, a param that is not active and a value out of its range.
 */
export function policyProblems(policy: PolicySpec, registry: PolicyRegistry): string[] {
  return examine(policy, registry).problems;
}

/**
 * This function gives the definition of a policy and the value of each active param. A param with no value gets its default.
 *
 * @throws RangeError when the policy has a problem
 */
export function resolvePolicy(policy: PolicySpec, registry: PolicyRegistry): ResolvedPolicy {
  const { problems, resolved } = examine(policy, registry);
  if (resolved === undefined) throw new RangeError(problems.join(" "));
  return resolved;
}

/** This function gives the time for which a resolved policy reads an ended record after its end. It is infinite for a policy with no `historyMs`. */
export function historyOf(policy: ResolvedPolicy): number {
  return policy.definition.historyMs?.(policy.params) ?? Number.POSITIVE_INFINITY;
}

/** The `historyMs` of a policy that reads no record of an ended job. The records of the jobs that wait or run stay after a prune. */
export const NO_HISTORY = (): number => 0;

/**
 * This function gives the strategy space of the policies of a registry. The space has one stage, and each kind of
 * policy is one option of it. Thus the tools of `@mark1russell7/strategy-space` check, count, name and sample policies.
 */
export function policySpace(registry: PolicyRegistry): StrategySpace {
  return {
    schema: STRATEGY_SPACE_SCHEMA,
    engine: POLICY_SPACE,
    version: "1",
    stages: [{ name: POLICY_STAGE, options: [...registry.values()].map((definition) => ({ id: definition.kind, params: definition.params })) }],
  };
}

/** This function gives the config of a policy in the strategy space of the policies. */
export function policyConfig(policy: PolicySpec): StrategyConfig {
  return { space: POLICY_SPACE, stages: { [POLICY_STAGE]: policy.params === undefined ? { option: policy.kind } : { option: policy.kind, params: policy.params } } };
}

/**
 * This function gives the policy of a config of the strategy space of the policies.
 *
 * @throws RangeError when the config has no option for the stage of the policies
 */
export function policyOf(config: StrategyConfig): PolicySpec {
  const choice = config.stages[POLICY_STAGE];
  if (choice === undefined || choice === null) throw new RangeError(`The config has no option for the stage ${POLICY_STAGE}.`);
  return choice.params === undefined ? { kind: choice.option } : { kind: choice.option, params: choice.params };
}

/**
 * This function gives the number of a param of a resolved policy.
 *
 * @throws RangeError when the param has no number
 */
export function numberParam(params: PolicyParams, name: string): number {
  const value = params[name];
  if (typeof value !== "number") throw new RangeError(`The param ${name} has no number.`);
  return value;
}
