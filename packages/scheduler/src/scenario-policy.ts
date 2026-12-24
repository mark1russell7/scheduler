/**
 * The policies of a scenario as a strategy space. A scenario names one policy of a plan of work items, with its params.
 *
 * - Each policy is one option of the one stage of the space `SCENARIO_POLICY_SPACE`. The params of an option have a range and a default.
 * - `parseScenarioPolicy` reads a policy block of a scenario document. The config check of the space decides if the block is good.
 * - Thus the tools of `@mark1russell7/strategy-space` check, count, name and sample the policies of a scenario, with no second model.
 * - The module is pure. It reads no file.
 */
import { isRecord } from "@mark1russell7/optional/read";
import { STRATEGY_SPACE_SCHEMA, checkConfig, paramProblem, type ParamValue, type SpaceParam, type StrategyConfig, type StrategySpace } from "@mark1russell7/strategy-space";
import { POLICY_STAGE } from "./policy.ts";

/** The policies that a scenario can name. */
export const SCENARIO_POLICIES = ["multiqueue", "priority", "cost-of-delay", "due-date", "fair-share", "worth-per-token"] as const;

/** The id of a policy of a scenario. */
export type ScenarioPolicyId = (typeof SCENARIO_POLICIES)[number];

/** The largest time of a param of a scenario policy: 365 days, in hours. */
const YEAR_HOURS = 8760;

/**
 * The params of each policy of a scenario, with the range and the default of each. A policy with an empty list takes no param.
 *
 * - `multiqueue`: `agingHours` and `windowHours`, from 0 to 8760 hours. The default of each is 24 hours.
 * - `worth-per-token`: `values`, the source of the worth of each item: `priors` or `measured`.
 *
 * The policies `cost-of-delay` and `worth-per-token` name a goal and not a formula. `SCENARIO_SCORES` has the exact formula of each score.
 */
export const SCENARIO_POLICY_PARAMS: Readonly<Record<ScenarioPolicyId, readonly SpaceParam[]>> = {
  multiqueue: [
    { name: "agingHours", kind: "real", min: 0, max: YEAR_HOURS, default: 24 },
    { name: "windowHours", kind: "real", min: 0, max: YEAR_HOURS, default: 24 },
  ],
  priority: [],
  "cost-of-delay": [],
  "due-date": [],
  "fair-share": [],
  "worth-per-token": [{ name: "values", kind: "enum", values: ["priors", "measured"], default: "priors" }],
};

/** The text of each param of each policy of a scenario, for a person. */
export const SCENARIO_PARAM_ABOUT: Readonly<Record<ScenarioPolicyId, Readonly<Record<string, string>>>> = {
  multiqueue: {
    agingHours: "The wait of the oldest candidate of a queue that adds one full worker to the queue. 0 turns aging off.",
    windowHours: "The window of the served picks: a run that ended in it counts in the load of its queue.",
  },
  priority: {},
  "cost-of-delay": {},
  "due-date": {},
  "fair-share": {},
  "worth-per-token": {
    values: "The source of the worth of each item: the priors, or measured values.",
  },
};

/** The name of the strategy space of the scenario policies. A config of the space names it. */
export const SCENARIO_POLICY_SPACE_NAME = "scheduler-scenario-policy";

/**
 * The strategy space of the scenario policies. The space has one stage, `policy`, and each policy of a scenario is one option of it.
 * The params of an option are the params of the policy.
 */
export const SCENARIO_POLICY_SPACE: StrategySpace = {
  schema: STRATEGY_SPACE_SCHEMA,
  engine: SCENARIO_POLICY_SPACE_NAME,
  version: "1",
  stages: [{ name: POLICY_STAGE, options: SCENARIO_POLICIES.map((id) => ({ id, params: SCENARIO_POLICY_PARAMS[id] })) }],
};

/** The policy of a scenario, with each param. A param that the document leaves out has its default. */
export interface ScenarioPolicy {
  readonly id: ScenarioPolicyId;
  readonly params: Readonly<Record<string, ParamValue>>;
}

/** The result of `parseScenarioPolicy`. */
export interface ParsedScenarioPolicy {
  /** The policy, or `null` when the block has a problem. */
  readonly policy: ScenarioPolicy | null;
  /** The id of the policy when the block names a known policy, also when a param has a problem. A caller can check the id against other fields. */
  readonly id: ScenarioPolicyId | null;
  /** The problems of the block. An empty list tells that the block is good. */
  readonly problems: readonly string[];
}

/** This function tells if a value is the id of a scenario policy. */
export function isScenarioPolicyId(value: unknown): value is ScenarioPolicyId {
  return typeof value === "string" && (SCENARIO_POLICIES as readonly string[]).includes(value);
}

/** This function gives the config of a scenario policy in the space `SCENARIO_POLICY_SPACE`. */
export function scenarioPolicyConfig(policy: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> | undefined }): StrategyConfig {
  const params = policy.params === undefined ? undefined : (policy.params as Readonly<Record<string, ParamValue>>);
  return { space: SCENARIO_POLICY_SPACE_NAME, stages: { [POLICY_STAGE]: params === undefined ? { option: policy.id } : { option: policy.id, params } } };
}

/** This function gives the text of the rule of a param, for a problem. */
function ruleText(param: SpaceParam): string {
  return param.kind === "enum" ? `needs one of ${(param.values ?? []).join(", ")}` : `needs a number from ${String(param.min)} to ${String(param.max)}`;
}

/**
 * This function reads the policy block of a scenario: `{ id, params }`. A param that the block leaves out gets its default.
 * The config check of `SCENARIO_POLICY_SPACE` decides if the block is good. A block with a problem gives no policy, so the caller fails closed.
 * The block can have other fields. The function does not read them.
 */
export function parseScenarioPolicy(value: unknown): ParsedScenarioPolicy {
  if (!isRecord(value)) return { policy: null, id: null, problems: ["policy needs an object with an id."] };
  const id = value["id"];
  if (!isScenarioPolicyId(id)) return { policy: null, id: null, problems: [`policy.id needs one of ${SCENARIO_POLICIES.join(", ")}.`] };
  const raw = value["params"] === undefined ? {} : value["params"];
  if (!isRecord(raw)) return { policy: null, id, problems: ["policy.params needs an object."] };
  // A param with the value undefined is a param that the block leaves out.
  const given = Object.fromEntries(Object.entries(raw).filter(([, entry]) => entry !== undefined));
  const rules = SCENARIO_POLICY_PARAMS[id];
  const problems: string[] = [];
  for (const key of Object.keys(given)) if (!rules.some((rule) => rule.name === key)) problems.push(`The policy ${id} has no parameter ${key}.`);
  const params: Record<string, ParamValue> = {};
  for (const rule of rules) {
    const entry = Object.hasOwn(given, rule.name) ? given[rule.name] : rule.default;
    if (paramProblem(rule, entry) === undefined) params[rule.name] = entry as ParamValue;
    else problems.push(`policy.params.${rule.name} ${ruleText(rule)}.`);
  }
  // The config check of the space holds the same rules. A break that the lines above do not tell goes into the list as it is.
  const breaks = checkConfig(SCENARIO_POLICY_SPACE, scenarioPolicyConfig({ id, params: given }));
  if (problems.length === 0) problems.push(...breaks.map((entry) => entry.detail));
  return problems.length === 0 ? { policy: { id, params }, id, problems } : { policy: null, id, problems };
}

/**
 * This function gives the scenario policy of a config of the space `SCENARIO_POLICY_SPACE`, with each param.
 * A search over the space gives configs, and this function turns each config back into a policy block.
 *
 * @throws RangeError when the config breaks the config check of the space
 */
export function scenarioPolicyOf(config: StrategyConfig): ScenarioPolicy {
  const breaks = checkConfig(SCENARIO_POLICY_SPACE, config);
  if (breaks.length > 0) throw new RangeError(breaks.map((entry) => entry.detail).join(" "));
  const choice = config.stages[POLICY_STAGE];
  const parsed = parseScenarioPolicy({ id: choice?.option, params: choice?.params });
  if (parsed.policy === null) throw new RangeError(parsed.problems.join(" "));
  return parsed.policy;
}
