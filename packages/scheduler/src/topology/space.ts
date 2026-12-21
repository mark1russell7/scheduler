/**
 * The topology policy space: the ways to put work items into model sessions, as points of one strategy space.
 *
 * - The space has eight axes. Each axis is one stage of the space, and each value of an axis is one option of its stage.
 * - The constraints of the space hold the rules between the axes. The config check of `@mark1russell7/strategy-space` applies them.
 * - The presets `T1` to `T9` are the named configs of the space.
 * - The module is pure. It reads no file.
 */
import { STRATEGY_SPACE_SCHEMA, checkConfig, type SpaceConstraint, type StrategyConfig, type StrategySpace } from "@mark1russell7/strategy-space";

/**
 * The axes of the topology space, each with its closed set of values.
 *
 * - `sessionKey`: the thing that one long session is for. With workers, the long session is the parent. The value `item` gives one session for each item.
 * - `sessionsPerKey`: one session for each key, or sessions in proportion to the open work of the key.
 * - `sessionLife`: the life of the session that does an item.
 * - `contextPolicy`: the thing that a session does with its context when it takes an item.
 * - `workerKind`: the kind of the worker that does an item: no worker, a subagent in the process of the session, or a headless process.
 * - `wipPerSession`: the most items in progress in one session.
 * - `classes`: one class of worker, or worker classes with an escalation to the next class.
 * - `pick`: the rule that picks the next item: the queue of the key, the multiqueue, or the multiqueue with a warm repository first.
 */
export const TOPOLOGY_AXES = {
  sessionKey: ["none", "repository", "initiative", "item"],
  sessionsPerKey: ["one", "by-open-work"],
  sessionLife: ["long", "item"],
  contextPolicy: ["continue", "clear", "fork", "resume", "fresh"],
  workerKind: ["none", "subagent", "headless"],
  wipPerSession: ["1", "2", "3"],
  classes: ["one", "worker-classes"],
  pick: ["key-queue", "multiqueue", "multiqueue-warm"],
} as const;

/** The name of an axis of the topology space. */
export type TopologyAxis = keyof typeof TOPOLOGY_AXES;

/** The names of the axes, in the order of the stages of the space. */
export const TOPOLOGY_AXIS_NAMES: readonly TopologyAxis[] = ["sessionKey", "sessionsPerKey", "sessionLife", "contextPolicy", "workerKind", "wipPerSession", "classes", "pick"];

/** The context policy of a session. */
export type ContextPolicy = (typeof TOPOLOGY_AXES.contextPolicy)[number];

/** The kind of a worker. */
export type WorkerKind = (typeof TOPOLOGY_AXES.workerKind)[number];

/** One point of the topology space: one value for each axis. The work in progress is a number from 1 to 3. */
export interface TopologyPoint {
  readonly sessionKey: (typeof TOPOLOGY_AXES.sessionKey)[number];
  readonly sessionsPerKey: (typeof TOPOLOGY_AXES.sessionsPerKey)[number];
  readonly sessionLife: (typeof TOPOLOGY_AXES.sessionLife)[number];
  readonly contextPolicy: ContextPolicy;
  readonly workerKind: WorkerKind;
  readonly wipPerSession: 1 | 2 | 3;
  readonly classes: (typeof TOPOLOGY_AXES.classes)[number];
  readonly pick: (typeof TOPOLOGY_AXES.pick)[number];
}

/** A named point of the topology space. */
export interface TopologyPreset {
  readonly id: string;
  /** The text of the preset, for a person. */
  readonly name: string;
  readonly point: TopologyPoint;
}

/** The name of the topology space. A config of the space names it. */
export const TOPOLOGY_SPACE_NAME = "scheduler-topology";

const point = (values: TopologyPoint): TopologyPoint => values;

/**
 * The presets of the topology space. `T1` to `T5` are the first presets, and `T6` to `T9` are new.
 *
 * - `T2` with headless workers is the same point with `workerKind` `headless`.
 * - `T5` is `T4` with worker classes: an item can escalate one class up.
 */
export const TOPOLOGY_PRESETS: readonly TopologyPreset[] = [
  {
    id: "T1",
    name: "one session for each repository",
    point: point({ sessionKey: "repository", sessionsPerKey: "one", sessionLife: "long", contextPolicy: "continue", workerKind: "none", wipPerSession: 3, classes: "one", pick: "key-queue" }),
  },
  {
    id: "T2",
    name: "one session for each initiative, with workers",
    point: point({ sessionKey: "initiative", sessionsPerKey: "one", sessionLife: "item", contextPolicy: "fresh", workerKind: "subagent", wipPerSession: 3, classes: "one", pick: "key-queue" }),
  },
  {
    id: "T3",
    name: "agnostic workers on one queue",
    point: point({ sessionKey: "none", sessionsPerKey: "one", sessionLife: "long", contextPolicy: "continue", workerKind: "none", wipPerSession: 3, classes: "one", pick: "multiqueue-warm" }),
  },
  {
    id: "T4",
    name: "one headless session for each item",
    point: point({ sessionKey: "item", sessionsPerKey: "one", sessionLife: "item", contextPolicy: "fresh", workerKind: "headless", wipPerSession: 1, classes: "one", pick: "multiqueue" }),
  },
  {
    id: "T5",
    name: "one headless session for each item, with worker classes",
    point: point({ sessionKey: "item", sessionsPerKey: "one", sessionLife: "item", contextPolicy: "fresh", workerKind: "headless", wipPerSession: 1, classes: "worker-classes", pick: "multiqueue" }),
  },
  {
    id: "T6",
    name: "a subagent for each item",
    point: point({ sessionKey: "none", sessionsPerKey: "one", sessionLife: "item", contextPolicy: "fresh", workerKind: "subagent", wipPerSession: 3, classes: "one", pick: "multiqueue" }),
  },
  {
    id: "T7",
    name: "a clear after each done item",
    point: point({ sessionKey: "none", sessionsPerKey: "one", sessionLife: "long", contextPolicy: "clear", workerKind: "none", wipPerSession: 1, classes: "one", pick: "multiqueue-warm" }),
  },
  {
    id: "T8",
    name: "a fork of a small warm parent for each item",
    point: point({ sessionKey: "none", sessionsPerKey: "one", sessionLife: "item", contextPolicy: "fork", workerKind: "headless", wipPerSession: 3, classes: "one", pick: "multiqueue" }),
  },
  {
    id: "T9",
    name: "sessions for each repository in proportion to its open work",
    point: point({ sessionKey: "repository", sessionsPerKey: "by-open-work", sessionLife: "long", contextPolicy: "continue", workerKind: "none", wipPerSession: 3, classes: "one", pick: "key-queue" }),
  },
];

/** This function gives the reference to one option of the space. */
const ref = (stage: TopologyAxis, option: string): { readonly stage: string; readonly option: string } => ({ stage, option });

/**
 * The constraints of the topology space. Each rule of the design is one or more constraints of the form "if, then" or "if, then not".
 *
 * - The session key `item` needs the session life `item` and the worker kind `headless`.
 * - The session life `item` needs a worker: `subagent` or `headless`.
 * - The context policies `fresh` and `fork` need a worker. So the worker kind `none` permits only `continue`, `clear` and `resume`.
 * - The context policy `clear` needs one item in progress in each session.
 * - The sessions `by-open-work` need the session key `repository` or `initiative`.
 */
export const TOPOLOGY_CONSTRAINTS: readonly SpaceConstraint[] = [
  { if: ref("sessionKey", "item"), then: ref("sessionLife", "item") },
  { if: ref("sessionKey", "item"), then: ref("workerKind", "headless") },
  { if: ref("sessionLife", "item"), then: { not: ref("workerKind", "none") } },
  { if: ref("contextPolicy", "fresh"), then: { not: ref("workerKind", "none") } },
  { if: ref("contextPolicy", "fork"), then: { not: ref("workerKind", "none") } },
  { if: ref("contextPolicy", "clear"), then: ref("wipPerSession", "1") },
  { if: ref("sessionsPerKey", "by-open-work"), then: { not: ref("sessionKey", "none") } },
  { if: ref("sessionsPerKey", "by-open-work"), then: { not: ref("sessionKey", "item") } },
];

/** This function gives the option of each axis of a point. */
function choicesOf(value: TopologyPoint): Record<string, { readonly option: string }> {
  return Object.fromEntries(TOPOLOGY_AXIS_NAMES.map((axis) => [axis, { option: String(value[axis]) }]));
}

/** This function gives the config of a point in the space `TOPOLOGY_SPACE`. */
export function topologyConfig(value: TopologyPoint): StrategyConfig {
  return { space: TOPOLOGY_SPACE_NAME, stages: choicesOf(value) };
}

/**
 * The topology space. Each axis is one stage, and each value of an axis is one option with no params.
 * The constraints are `TOPOLOGY_CONSTRAINTS`, and the named configs are the presets.
 */
export const TOPOLOGY_SPACE: StrategySpace = {
  schema: STRATEGY_SPACE_SCHEMA,
  engine: TOPOLOGY_SPACE_NAME,
  version: "1",
  stages: TOPOLOGY_AXIS_NAMES.map((axis) => ({ name: axis, options: TOPOLOGY_AXES[axis].map((id) => ({ id, params: [] })) })),
  constraints: TOPOLOGY_CONSTRAINTS,
  named: Object.fromEntries(TOPOLOGY_PRESETS.map((preset) => [preset.id, topologyConfig(preset.point)])),
};

/**
 * This function gives the problems of a point. A problem is a value out of the closed set of its axis, or a break of a constraint.
 * An empty list tells that the point is good.
 */
export function topologyProblems(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return ["A topology point needs an object with one value for each axis."];
  const record = value as Readonly<Record<string, unknown>>;
  const problems: string[] = [];
  for (const axis of TOPOLOGY_AXIS_NAMES) {
    const given = record[axis];
    const allowed: readonly string[] = TOPOLOGY_AXES[axis];
    if (!allowed.includes(String(given)) || (axis === "wipPerSession" ? typeof given !== "number" : typeof given !== "string")) {
      problems.push(`The axis ${axis} needs one of ${allowed.join(", ")}.`);
    }
  }
  for (const key of Object.keys(record)) if (!(TOPOLOGY_AXIS_NAMES as readonly string[]).includes(key)) problems.push(`A topology point has no axis ${key}.`);
  if (problems.length > 0) return problems;
  return checkConfig(TOPOLOGY_SPACE, topologyConfig(value as TopologyPoint)).map((entry) => entry.detail);
}

/**
 * This function gives the point of a config of the space `TOPOLOGY_SPACE`. A search over the space gives configs, and this function
 * turns each config back into a point.
 *
 * @throws RangeError when the config breaks the config check of the space
 */
export function topologyOf(config: StrategyConfig): TopologyPoint {
  const breaks = checkConfig(TOPOLOGY_SPACE, config);
  if (breaks.length > 0) throw new RangeError(breaks.map((entry) => entry.detail).join(" "));
  const option = (axis: TopologyAxis): string => config.stages[axis]?.option ?? "";
  const values = Object.fromEntries(TOPOLOGY_AXIS_NAMES.map((axis) => [axis, axis === "wipPerSession" ? Number(option(axis)) : option(axis)]));
  return values as unknown as TopologyPoint;
}

/** This function gives the preset with an id, or `undefined`. */
export function topologyPreset(id: string): TopologyPreset | undefined {
  return TOPOLOGY_PRESETS.find((preset) => preset.id === id);
}
