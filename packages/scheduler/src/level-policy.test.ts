import { random, type Random } from "@mark1russell7/rigor-generators";
import { checkSpace, configId, enumerateSpace } from "@mark1russell7/strategy-space";
import { describe, expect, it } from "vitest";
import {
  LEVELS,
  LEVEL_POLICIES,
  LEVEL_POLICY_SPACE,
  applyLevelStep,
  levelPoliciesOf,
  levelPolicyConfig,
  levelProblems,
  levelReorg,
  type LevelBox,
  type LevelPolicies,
  type LevelShare,
  type LevelTree,
} from "./level-policy.ts";

/** A host with a virtual machine of agents, a pool of 4 slots of 8 units, and a cache. The pool keeps 1 slot. */
const HOST: LevelBox = {
  id: "host",
  level: "host",
  capacity: 100,
  reserve: 4,
  shares: [
    { id: "cache", limit: 16, floor: 6 },
    { id: "pool", limit: 32, floor: 8, step: 8 },
    { id: "agents", limit: 40, floor: 20, box: "vm" },
  ],
};
const VM: LevelBox = { id: "vm", level: "vm", capacity: 40, shares: [{ id: "builds", limit: 24, floor: 8 }, { id: "sessions", limit: 16, floor: 12 }] };
const TREE: LevelTree = { policies: { host: "in-order", vm: "most-room" }, boxes: [HOST, VM] };

/** This function gives the tree with another host or another virtual machine. */
const withHost = (change: Partial<LevelBox>): LevelTree => ({ ...TREE, boxes: [{ ...HOST, ...change }, VM] });
const withVm = (change: Partial<LevelBox>): LevelTree => ({ ...TREE, boxes: [HOST, { ...VM, ...change }] });
const withShare = (id: string, change: Partial<LevelShare>): LevelTree => withHost({ shares: HOST.shares.map((share) => (share.id === id ? { ...share, ...change } : share)) });

/** This function gives the sums that a tree breaks. It reads the amounts only, and it does not use the config check. */
function brokenSums(tree: LevelTree): string[] {
  return tree.boxes.flatMap((box) => {
    const sum = box.shares.reduce((total, share) => total + share.limit, box.reserve ?? 0);
    const over = box.shares.filter((share) => (tree.boxes.find((each) => each.id === share.box)?.capacity ?? 0) > share.limit);
    return [...(sum > box.capacity ? [`${box.id}: ${sum} over ${box.capacity}`] : []), ...over.map((share) => `${box.id}/${share.id}`)];
  });
}

describe("the space of the level policies", () => {
  it("is a good space with one stage for each level, and each config is a record of policies", () => {
    expect(checkSpace(LEVEL_POLICY_SPACE)).toEqual([]);
    expect(LEVEL_POLICY_SPACE.stages.map((stage) => stage.name)).toEqual(LEVELS);
    const configs = [...enumerateSpace(LEVEL_POLICY_SPACE, { mode: "grid", levels: 2 })];
    expect(configs).toHaveLength(LEVEL_POLICIES.length ** LEVELS.length);
    for (const config of configs) expect(configId(LEVEL_POLICY_SPACE, levelPolicyConfig(levelPoliciesOf(config)))).toBe(configId(LEVEL_POLICY_SPACE, config));
  });

  it("gives the policy fixed to a level that the record leaves out, and refuses another config", () => {
    expect(levelPoliciesOf(levelPolicyConfig({ host: "in-order" }))).toEqual({ rack: "fixed", host: "in-order", vm: "fixed", job: "fixed" });
    expect(() => levelPoliciesOf(levelPolicyConfig({ host: "largest" } as unknown as LevelPolicies))).toThrow(RangeError);
  });
});

describe("the config check of the levels", () => {
  it("takes a good tree", () => {
    expect(levelProblems(TREE)).toEqual([]);
    expect(levelProblems({ policies: {}, boxes: [] })).toEqual([]);
  });

  it("refuses floors over the capacity, and limits over the capacity", () => {
    expect(levelProblems(withHost({ capacity: 37 }))).toEqual(["The floors and the reserve of the box host are 38, over its capacity 37."]);
    expect(levelProblems(withHost({ capacity: 38 }))).toEqual(["The limits and the reserve of the box host are 92, over its capacity 38."]);
    expect(levelProblems(withHost({ capacity: 91 }))).toEqual(["The limits and the reserve of the box host are 92, over its capacity 91."]);
    expect(levelProblems(withHost({ capacity: 92 }))).toEqual([]);
  });

  it("refuses a share that can shrink below the need of its box", () => {
    expect(levelProblems(withShare("agents", { floor: 19 }))).toEqual(["The share agents of the box host can shrink to 19, and its box vm needs 20 or more."]);
    // Under the policy `fixed` the shares of the machine do not shrink, so it needs all of its limits.
    expect(levelProblems({ ...TREE, policies: { host: "in-order" } })).toEqual(["The share agents of the box host can shrink to 20, and its box vm needs 40 or more."]);
    expect(levelProblems(withVm({ capacity: 41 }))).toEqual(["The box vm has the capacity 41, over the limit 40 of its share."]);
  });

  it("refuses amounts that are not whole, a floor over its limit and a part of a step", () => {
    for (const limit of [16.5, Number.NaN, Number.POSITIVE_INFINITY, -1]) expect(levelProblems(withShare("cache", { limit }))).toHaveLength(1);
    expect(levelProblems(withShare("cache", { step: 0 }))).toHaveLength(1);
    expect(levelProblems(withShare("cache", { floor: 17 }))).toEqual(["The share cache of the box host has the floor 17 over its limit 16."]);
    expect(levelProblems(withShare("pool", { floor: 9 }))).toEqual(["The share pool of the box host has no whole count of steps between its floor and its limit."]);
    expect(levelProblems(withHost({ reserve: -1 }))).toHaveLength(1);
    expect(levelProblems(withHost({ capacity: 100.5 }))).toHaveLength(1);
  });

  it("refuses an unknown policy, an unknown level, and an id that is there two times", () => {
    expect(levelProblems({ ...TREE, policies: { ...TREE.policies, rack: "largest" } } as unknown as LevelTree)).toHaveLength(1);
    expect(levelProblems({ ...TREE, policies: { ...TREE.policies, cell: "fixed" } } as unknown as LevelTree)).toEqual(["There is no level cell."]);
    expect(levelProblems(withVm({ level: "cell" as "vm" }))).toEqual(["The box vm has the level cell, which is not a level."]);
    expect(levelProblems({ ...TREE, boxes: [HOST, VM, VM] })).toEqual(["The box vm is in the list two times."]);
    expect(levelProblems(withShare("cache", { id: "pool" }))).toHaveLength(1);
  });

  it("refuses a wrong link: no box, two shares of one box, a level that is not lower, and a circle", () => {
    expect(levelProblems(withShare("agents", { box: "other" }))).toEqual(["The share agents of the box host names the box other, which is not in the tree."]);
    expect(levelProblems(withShare("pool", { box: "vm", floor: 24, limit: 40, step: 8 }))).toEqual(["The box vm is in two shares."]);
    expect(levelProblems(withVm({ level: "host" }))).toEqual(["The share agents of the box host is of the level host, and it holds the box vm of the level host."]);
    const lease = (id: string, box: string): LevelBox => ({ id, level: "job", capacity: 5, shares: [{ id: "part", limit: 5, floor: 5, box }] });
    expect(levelProblems({ policies: {}, boxes: [lease("a", "b"), lease("b", "a")] })).toEqual(["The box a is inside itself.", "The box b is inside itself."]);
    // A lease in a lease is good.
    expect(levelProblems({ policies: {}, boxes: [lease("a", "b"), { id: "b", level: "job", capacity: 5, shares: [] }] })).toEqual([]);
  });
});

describe("a reorg", () => {
  it("takes the free room first, with no shrink", () => {
    const { granted, short, steps } = levelReorg(TREE, { box: "host", share: "cache", amount: 8 });
    expect({ granted, short, steps }).toEqual({ granted: true, short: 0, steps: [{ box: "host", share: "cache", from: 16, to: 24 }] });
  });

  it("shrinks the shares in the order of the list, in whole slots, before the growth", () => {
    // The host has 8 free units. The cache gives 10 units, and the pool gives one slot for the last 2 units.
    expect(levelReorg(TREE, { box: "host", share: "agents", amount: 20 }).steps).toEqual([
      { box: "host", share: "cache", from: 16, to: 6 },
      { box: "host", share: "pool", from: 32, to: 24 },
      { box: "host", share: "agents", from: 40, to: 60 },
      { box: "vm", share: null, from: 40, to: 60 },
    ]);
  });

  it("shrinks the share with the most room first under the policy most-room", () => {
    const tree: LevelTree = { ...TREE, policies: { ...TREE.policies, host: "most-room" } };
    expect(levelReorg(tree, { box: "host", share: "agents", amount: 20 }).steps[0]).toEqual({ box: "host", share: "pool", from: 32, to: 16 });
  });

  it("keeps the slots of the floor of the pool, and tells the amount that is short", () => {
    // 8 free units, 10 of the cache and 3 slots: 42 units.
    expect(levelReorg(TREE, { box: "host", share: "agents", amount: 42 }).tree.boxes[0]?.shares.map((share) => share.limit)).toEqual([6, 8, 82]);
    expect(levelReorg(TREE, { box: "host", share: "agents", amount: 43 })).toEqual({ granted: false, short: 1, steps: [], tree: TREE });
  });

  it("shrinks the box in a share before the share", () => {
    // The pool asks for 3 slots: 8 free units, 10 of the cache, and 6 of the agents. The builds have the most room.
    expect(levelReorg(TREE, { box: "host", share: "pool", amount: 24 }).steps).toEqual([
      { box: "host", share: "cache", from: 16, to: 6 },
      { box: "vm", share: "builds", from: 24, to: 18 },
      { box: "vm", share: null, from: 40, to: 34 },
      { box: "host", share: "agents", from: 40, to: 34 },
      { box: "host", share: "pool", from: 32, to: 56 },
    ]);
  });

  it("does not shrink a share under the policy fixed, and keeps the box in the floor of its share", () => {
    const fixed = withShare("agents", { floor: 40 });
    const tree: LevelTree = { policies: {}, boxes: [fixed.boxes[0] as LevelBox, { ...VM, shares: [{ id: "builds", limit: 20, floor: 8 }, { id: "sessions", limit: 16, floor: 12 }] }] };
    expect(levelReorg(tree, { box: "host", share: "cache", amount: 9 })).toMatchObject({ granted: false, short: 1 });
    expect(levelReorg(tree, { box: "vm", share: "builds", amount: 4 }).granted).toBe(true);
    // The machine grew to 50 units, and its share keeps the floor 40.
    const grown = levelReorg({ ...tree, policies: {} }, { box: "host", share: "agents", amount: 8 }).tree;
    expect(levelReorg(grown, { box: "vm", share: "builds", amount: 5 })).toMatchObject({ granted: false, short: 1 });
  });

  it("refuses a tree with a problem, an unknown share and an amount that is not good", () => {
    expect(() => levelReorg(withHost({ capacity: 37 }), { box: "host", share: "cache", amount: 1 })).toThrow("over its capacity 37");
    expect(() => levelReorg(TREE, { box: "host", share: "other", amount: 1 })).toThrow(RangeError);
    expect(() => levelReorg(TREE, { box: "other", share: "cache", amount: 1 })).toThrow(RangeError);
    for (const amount of [0, -8, 4, 8.5]) expect(() => levelReorg(TREE, { box: "host", share: "pool", amount })).toThrow(RangeError);
  });
});

/** This function gives a seeded box of a level that fits in `capacity`, with the boxes inside it. Its first number is the least capacity of the box. */
function drawBox(r: Random, policies: LevelPolicies, depth: number, id: string, capacity: number): { readonly least: number; readonly boxes: LevelBox[] } {
  const level = LEVELS[depth] ?? "job";
  const boxes: LevelBox[] = [];
  const shares: LevelShare[] = [];
  const reserve = r.int(0, Math.floor(capacity / 8));
  let free = capacity - reserve;
  for (let index = 0; index < r.int(1, 4); index += 1) {
    const limit = r.int(0, free);
    free -= limit;
    const child = depth + 1 < LEVELS.length && limit > 4 && r.chance(0.5) ? drawBox(r, policies, depth + 1, `${id}.${index}`, r.int(1, limit)) : undefined;
    const step = r.int(1, 5);
    const least = child?.least ?? 0;
    const floor = limit - r.int(0, Math.floor((limit - least) / step)) * step;
    shares.push({ id: `s${index}`, limit, floor, step, ...(child === undefined ? {} : { box: `${id}.${index}` }) });
    boxes.push(...(child?.boxes ?? []));
  }
  const least = shares.reduce((sum, share) => sum + ((policies[level] ?? "fixed") === "fixed" ? share.limit : share.floor), reserve);
  return { least, boxes: [{ id, level, capacity, reserve, shares }, ...boxes] };
}

/** This function gives a seeded good tree. */
function drawTree(r: Random): LevelTree {
  const policies = Object.fromEntries(LEVELS.map((level) => [level, r.pick(LEVEL_POLICIES)])) as LevelPolicies;
  return { policies, boxes: drawBox(r, policies, 0, "top", r.int(20, 200)).boxes };
}

/** This function gives a seeded ask of a tree. */
function drawAsk(r: Random, tree: LevelTree): { readonly box: string; readonly share: string; readonly amount: number } {
  const box = r.pick(tree.boxes);
  const share = r.pick(box.shares);
  return { box: box.id, share: share.id, amount: r.int(1, 6) * (share.step ?? 1) };
}

describe("the sum over seeded trees", () => {
  it("holds after each step of each ask, and each tree after a reorg is good", () => {
    let granted = 0;
    let shrinks = 0;
    let nested = 0;
    for (let seed = 0; seed < 400; seed += 1) {
      const r = random(20261222).fork(`levels ${seed}`);
      let tree = drawTree(r);
      expect(levelProblems(tree), `seed ${seed}`).toEqual([]);
      for (let turn = 0; turn < 12; turn += 1) {
        const ask = drawAsk(r, tree);
        const result = levelReorg(tree, ask);
        let at = tree;
        for (const step of result.steps) {
          at = applyLevelStep(at, step);
          expect(brokenSums(at), `seed ${seed}`).toEqual([]);
          if (step.to < step.from) shrinks += 1;
          if (step.to < step.from && step.box !== ask.box) nested += 1;
        }
        expect(at).toEqual(result.tree);
        expect(levelProblems(result.tree), `seed ${seed}`).toEqual([]);
        if (result.granted) granted += 1;
        tree = result.tree;
      }
    }
    // The seeded asks reach each kind of step.
    expect(granted).toBeGreaterThan(500);
    expect(shrinks).toBeGreaterThan(500);
    expect(nested).toBeGreaterThan(50);
  });

  it("breaks when the growth comes before the shrinks, so the order of the steps holds the sum", () => {
    let broken = 0;
    for (let seed = 0; seed < 100; seed += 1) {
      const r = random(20261222).fork(`levels ${seed}`);
      const tree = drawTree(r);
      const steps = [...levelReorg(tree, drawAsk(r, tree)).steps].reverse();
      let at = tree;
      if (steps.some((step) => brokenSums((at = applyLevelStep(at, step))).length > 0)) broken += 1;
    }
    expect(broken).toBeGreaterThan(5);
  });

  it("is broken by each tree that the check refuses for its sums", () => {
    // The shares go down to their floors, which is the most that a reorg can take. The sum is still over the capacity.
    const refused = withHost({ capacity: 37 });
    const least: LevelTree = { ...refused, boxes: refused.boxes.map((box) => ({ ...box, shares: box.shares.map((share) => ({ ...share, limit: share.floor })) })) };
    expect(brokenSums(least)).toContain("host: 38 over 37");
    // A share at its floor is smaller than the need of its box, so the box is over its share or over its own capacity.
    const agents = withShare("agents", { floor: 19 });
    expect(levelProblems(agents)).toHaveLength(1);
    const shrunk = [{ box: "vm", share: "builds", from: 24, to: 8 }, { box: "vm", share: "sessions", from: 16, to: 12 }, { box: "vm", share: null, from: 40, to: 19 }, { box: "host", share: "agents", from: 40, to: 19 }].reduce(applyLevelStep, agents);
    expect(brokenSums(shrunk)).toEqual(["vm: 20 over 19"]);
  });
});
