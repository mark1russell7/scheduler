/**
 * A policy for each level of a shared computer, as data: the rack, a host, a virtual machine and a job.
 *
 * - A box is one arbiter with a capacity, for example a host with its memory. It divides the capacity into shares.
 * - A share has a limit, which is its size at this time. Its floor is the least size that the policy leaves to it.
 * - A share can hold a box of a lower level. So the boxes are a tree, and a job can hold a box of nested jobs.
 * - The policy of a level tells which share of a box shrinks first when another share asks for more.
 * - `levelProblems` is the config check. It refuses a tree that can break the sum, for example floors over the memory.
 * - `levelReorg` gives the steps of one ask: first each shrink, and then the growth. So the sum holds after each step.
 *
 * The policies are a strategy space. The module is pure, and each amount is a whole number in one unit, for example MiB.
 * A host with two resources has one tree for each of them.
 */
import { STRATEGY_SPACE_SCHEMA, checkConfig, type StrategyConfig, type StrategySpace } from "@mark1russell7/strategy-space";

/** The levels, from the top level to the lowest level. */
export const LEVELS = ["rack", "host", "vm", "job"] as const;

/** The id of a level. */
export type LevelId = (typeof LEVELS)[number];

/**
 * The policies of a level:
 *
 * - `fixed`: no share shrinks. A share grows only into the free room.
 * - `in-order`: the shares shrink in the order of the list, each one down to its floor before the next one.
 * - `most-room`: the share that has the most room above its floor shrinks first.
 */
export const LEVEL_POLICIES = ["fixed", "in-order", "most-room"] as const;

/** The id of a policy of a level. */
export type LevelPolicyId = (typeof LEVEL_POLICIES)[number];

/** The name of the strategy space of the level policies. A config of the space names it. */
export const LEVEL_POLICY_SPACE_NAME = "scheduler-level-policy";

/** The strategy space of the level policies. Each level is one stage, and each policy is one option of the stage. */
export const LEVEL_POLICY_SPACE: StrategySpace = {
  schema: STRATEGY_SPACE_SCHEMA,
  engine: LEVEL_POLICY_SPACE_NAME,
  version: "1",
  stages: LEVELS.map((level) => ({ name: level, options: LEVEL_POLICIES.map((id) => ({ id, params: [] })) })),
};

/** The policy of each level. A level that the record leaves out has the policy `fixed`. */
export type LevelPolicies = Readonly<Partial<Record<LevelId, LevelPolicyId>>>;

/** One share of a box. */
export interface LevelShare {
  readonly id: string;
  /** The size of the share at this time. The holder of the share does not go over it. */
  readonly limit: number;
  /** The least size of the share. A reorg does not take more. For a pool of slots, it is the size of the slots that the pool keeps. */
  readonly floor: number;
  /** The size of one step of the share, for example of one slot of a pool. The default is 1. */
  readonly step?: number | undefined;
  /** The id of the box that divides this share again. */
  readonly box?: string | undefined;
}

/** One box: an arbiter with a capacity. */
export interface LevelBox {
  readonly id: string;
  readonly level: LevelId;
  readonly capacity: number;
  /** The amount that no share gets, for example the memory of the host itself. The default is 0. */
  readonly reserve?: number | undefined;
  readonly shares: readonly LevelShare[];
}

/** The boxes of a computer or a rack, with the policy of each level. */
export interface LevelTree {
  readonly policies: LevelPolicies;
  readonly boxes: readonly LevelBox[];
}

/** One ask: a share of a box asks for more. */
export interface LevelAsk {
  readonly box: string;
  readonly share: string;
  /** The amount above the limit of the share, in whole steps of the share. */
  readonly amount: number;
}

/** One step of a reorg. A step with the share `null` changes the capacity of the box. */
export interface LevelStep {
  readonly box: string;
  readonly share: string | null;
  readonly from: number;
  readonly to: number;
}

/** The result of `levelReorg`. */
export interface LevelReorg {
  readonly granted: boolean;
  /** The amount that the box does not have. It is 0 when the ask is granted. */
  readonly short: number;
  /** The steps in their order. An ask that is not granted has no step. */
  readonly steps: readonly LevelStep[];
  /** The tree after the steps. */
  readonly tree: LevelTree;
}

/** This function gives the policy of a level. */
function policyAt(policies: LevelPolicies, level: LevelId): LevelPolicyId {
  return policies[level] ?? "fixed";
}

/** This function gives the config of the level policies in the space `LEVEL_POLICY_SPACE`. */
export function levelPolicyConfig(policies: LevelPolicies): StrategyConfig {
  return { space: LEVEL_POLICY_SPACE_NAME, stages: Object.fromEntries(LEVELS.map((level) => [level, { option: policyAt(policies, level) }])) };
}

/**
 * This function gives the level policies of a config of the space `LEVEL_POLICY_SPACE`.
 * A search over the space gives configs, and this function turns each config back into policies.
 *
 * @throws RangeError when the config breaks the config check of the space
 */
export function levelPoliciesOf(config: StrategyConfig): LevelPolicies {
  const breaks = checkConfig(LEVEL_POLICY_SPACE, config);
  if (breaks.length > 0) throw new RangeError(breaks.map((entry) => entry.detail).join(" "));
  return Object.fromEntries(LEVELS.map((level) => [level, config.stages[level]?.option as LevelPolicyId]));
}

/** This function gives the sum of one field over the shares of a box, with the reserve of the box. */
function sumOf(box: LevelBox, field: "limit" | "floor"): number {
  return box.shares.reduce((sum, share) => sum + share[field], box.reserve ?? 0);
}

/** This function gives the least capacity that a box can have. Under the policy `fixed` no share shrinks, so it is the sum of the limits. */
function leastOf(box: LevelBox, policies: LevelPolicies): number {
  return sumOf(box, policyAt(policies, box.level) === "fixed" ? "limit" : "floor");
}

/** This function tells if a value is a whole amount that is not below `min`. */
function isAmount(value: number, min = 0): boolean {
  return Number.isSafeInteger(value) && value >= min;
}

/** This function gives the problems of the amounts of one box. */
function boxProblems(box: LevelBox): string[] {
  const problems: string[] = [];
  if (!isAmount(box.capacity)) problems.push(`The box ${box.id} needs a whole capacity that is not below 0.`);
  if (!isAmount(box.reserve ?? 0)) problems.push(`The box ${box.id} needs a whole reserve that is not below 0.`);
  const ids = new Set<string>();
  for (const share of box.shares) {
    const name = `The share ${share.id} of the box ${box.id}`;
    if (ids.has(share.id)) problems.push(`${name} is in the list two times.`);
    ids.add(share.id);
    if (!isAmount(share.limit) || !isAmount(share.floor) || !isAmount(share.step ?? 1, 1)) problems.push(`${name} needs a whole limit, floor and step. The step is above 0.`);
    else if (share.floor > share.limit) problems.push(`${name} has the floor ${share.floor} over its limit ${share.limit}.`);
    else if ((share.limit - share.floor) % (share.step ?? 1) !== 0) problems.push(`${name} has no whole count of steps between its floor and its limit.`);
  }
  if (problems.length > 0) return problems;
  const floors = sumOf(box, "floor");
  const limits = sumOf(box, "limit");
  // Floors over the capacity are the worse fault, because no reorg can repair them.
  if (floors > box.capacity) problems.push(`The floors and the reserve of the box ${box.id} are ${floors}, over its capacity ${box.capacity}.`);
  else if (limits > box.capacity) problems.push(`The limits and the reserve of the box ${box.id} are ${limits}, over its capacity ${box.capacity}.`);
  return problems;
}

/** This function gives the problems of the links from the shares to their boxes. The amounts of the boxes are good. */
function linkProblems(tree: LevelTree): string[] {
  const problems: string[] = [];
  const byId = new Map(tree.boxes.map((box) => [box.id, box]));
  const parents = new Map<string, string>();
  for (const box of tree.boxes) {
    for (const share of box.shares) {
      if (share.box === undefined) continue;
      const name = `The share ${share.id} of the box ${box.id}`;
      const child = byId.get(share.box);
      if (child === undefined) {
        problems.push(`${name} names the box ${share.box}, which is not in the tree.`);
        continue;
      }
      if (parents.has(child.id)) problems.push(`The box ${child.id} is in two shares.`);
      parents.set(child.id, box.id);
      if (LEVELS.indexOf(child.level) <= LEVELS.indexOf(box.level) && !(child.level === "job" && box.level === "job")) problems.push(`${name} is of the level ${box.level}, and it holds the box ${child.id} of the level ${child.level}.`);
      if (child.capacity > share.limit) problems.push(`The box ${child.id} has the capacity ${child.capacity}, over the limit ${share.limit} of its share.`);
      const least = leastOf(child, tree.policies);
      if (least > share.floor) problems.push(`${name} can shrink to ${share.floor}, and its box ${child.id} needs ${least} or more.`);
    }
  }
  for (const box of tree.boxes) {
    const seen = new Set<string>();
    let at: string | undefined = box.id;
    while (at !== undefined && !seen.has(at)) {
      seen.add(at);
      at = parents.get(at);
    }
    if (at === box.id) problems.push(`The box ${box.id} is inside itself.`);
  }
  return problems;
}

/**
 * This function is the config check of a tree of boxes. An empty list tells that no reorg of the tree can break a sum.
 *
 * - The policy of each level is an option of the space `LEVEL_POLICY_SPACE`.
 * - The floors, and the limits, of a box fit in its capacity together with its reserve.
 * - A box fits in the limit of its share. It also fits in the floor of that share after its own shares shrink.
 *
 * @param tree - The boxes and the policy of each level.
 */
export function levelProblems(tree: LevelTree): string[] {
  const problems: string[] = [];
  for (const level of Object.keys(tree.policies)) if (!(LEVELS as readonly string[]).includes(level)) problems.push(`There is no level ${level}.`);
  problems.push(...checkConfig(LEVEL_POLICY_SPACE, levelPolicyConfig(tree.policies)).map((entry) => entry.detail));
  const ids = new Set<string>();
  for (const box of tree.boxes) {
    if (ids.has(box.id)) problems.push(`The box ${box.id} is in the list two times.`);
    ids.add(box.id);
    if (!LEVELS.includes(box.level)) problems.push(`The box ${box.id} has the level ${String(box.level)}, which is not a level.`);
    problems.push(...boxProblems(box));
  }
  return problems.length > 0 ? problems : linkProblems(tree);
}

/** This function gives the tree after one step. */
export function applyLevelStep(tree: LevelTree, step: LevelStep): LevelTree {
  const change = (box: LevelBox): LevelBox =>
    step.share === null ? { ...box, capacity: step.to } : { ...box, shares: box.shares.map((share) => (share.id === step.share ? { ...share, limit: step.to } : share)) };
  return { ...tree, boxes: tree.boxes.map((box) => (box.id === step.box ? change(box) : box)) };
}

/**
 * This function gives the steps of one ask. The box takes the amount from its free room first, and then from its other shares in the order of its policy.
 *
 * - Each shrink comes before the growth, and a box inside a share shrinks before its share. So each sum holds after each step.
 * - An ask that the box cannot give in full gets nothing. The box does not ask its own parent: that is a new ask of the host.
 * - A box with the policy `fixed` grows its shares only up to the floor of its own share, because its shares do not shrink later.
 *
 * @param tree - The boxes and the policy of each level.
 * @param ask - The share that asks, and the amount.
 * @throws RangeError when the tree has a problem, or when the ask is not good
 */
export function levelReorg(tree: LevelTree, ask: LevelAsk): LevelReorg {
  const problems = levelProblems(tree);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  const asker = tree.boxes.find((box) => box.id === ask.box);
  const target = asker?.shares.find((share) => share.id === ask.share);
  if (asker === undefined || target === undefined) throw new RangeError(`The tree has no share ${ask.share} of a box ${ask.box}.`);
  if (!isAmount(ask.amount, 1) || ask.amount % (target.step ?? 1) !== 0) throw new RangeError("The ask needs an amount of one or more whole steps of its share.");

  const steps: LevelStep[] = [];
  let after = tree;
  const boxOf = (id: string): LevelBox => after.boxes.find((box) => box.id === id) as LevelBox;
  const add = (step: LevelStep): void => {
    steps.push(step);
    after = applyLevelStep(after, step);
  };
  /** This function takes an amount from the shares of a box in the order of its policy. The caller knows that the shares have the room. */
  const take = (box: LevelBox, amount: number, except?: string): void => {
    const room = (share: LevelShare): number => share.limit - share.floor;
    const shares = box.shares.filter((share) => share.id !== except);
    if (policyAt(tree.policies, box.level) === "most-room") shares.sort((a, b) => room(b) - room(a));
    let left = amount;
    for (const share of shares) {
      const step = share.step ?? 1;
      const part = Math.min(room(share), Math.ceil(Math.max(0, left) / step) * step);
      if (part === 0) continue;
      const to = share.limit - part;
      const child = share.box === undefined ? undefined : boxOf(share.box);
      if (child !== undefined && child.capacity > to) {
        take(child, sumOf(child, "limit") - to);
        add({ box: child.id, share: null, from: child.capacity, to });
      }
      add({ box: box.id, share: share.id, from: share.limit, to });
      left -= part;
    }
  };

  const fixed = policyAt(tree.policies, asker.level) === "fixed";
  const holder = tree.boxes.flatMap((box) => box.shares).find((share) => share.box === asker.id);
  const bound = fixed && holder !== undefined ? Math.min(asker.capacity, holder.floor) : asker.capacity;
  const need = ask.amount - (bound - sumOf(asker, "limit"));
  const others = fixed ? 0 : asker.shares.reduce((sum, share) => sum + (share.id === target.id ? 0 : share.limit - share.floor), 0);
  if (need > others) return { granted: false, short: need - others, steps, tree };
  take(asker, need, target.id);
  add({ box: asker.id, share: target.id, from: target.limit, to: target.limit + ask.amount });
  if (target.box !== undefined) {
    const child = boxOf(target.box);
    add({ box: child.id, share: null, from: child.capacity, to: child.capacity + ask.amount });
  }
  return { granted: true, short: 0, steps, tree: after };
}
