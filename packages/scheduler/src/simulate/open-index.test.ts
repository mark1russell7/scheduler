/**
 * The tests of the index of the open jobs, and the gate of the work of one run. The gate counts reads, so it needs no clock.
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { emptyState, type Job } from "../model.ts";
import { POLICIES } from "../policies.ts";
import { resolvePolicy } from "../policy.ts";
import { openJobs } from "../tick.ts";
import { simulationTree, type SimulationInput } from "./input.ts";
import { OpenIndex } from "./open-index.ts";
import { runOnce, runPlan } from "./run.ts";

const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "work", size: 1, needs: { workers: 1 }, deps: [], priority: 0, affinity: null, since: 0, ...extra });

/** One step of a run: a ship of a job, some new jobs, or the start of an open job. Then the clock goes forward. */
type Step = { readonly kind: "ship"; readonly pick: number; readonly delay: number } | { readonly kind: "add"; readonly count: number } | { readonly kind: "start"; readonly pick: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("ship" as const), pick: fc.nat(30), delay: fc.integer({ min: -1, max: 4 }) }),
  fc.record({ kind: fc.constant("add" as const), count: fc.integer({ min: 1, max: 3 }) }),
  fc.record({ kind: fc.constant("start" as const), pick: fc.nat(30) }),
);

describe("the index of the open jobs", () => {
  it("opens a job at the last ship of its dependencies, and puts it at its place in the order", () => {
    const index = new OpenIndex();
    index.add([job("a", { deps: ["x", "y"], since: 1 }), job("b"), job("c", { deps: ["x"], since: 9 })]);
    expect(index.waiting).toBe(3);
    expect(index.at(0).open.map((each) => each.id)).toEqual(["b"]);
    index.ship("x", 2);
    expect(index.at(1).open.map((each) => each.id)).toEqual(["b"]);
    expect(index.at(2).open.map((each) => [each.id, each.since])).toEqual([["b", 0], ["c", 9]]);
    index.ship("y", 5);
    const { places, open } = index.at(5);
    expect(open.map((each) => [each.id, each.since])).toEqual([["a", 5], ["b", 0], ["c", 9]]);
    expect(places).toEqual([0, 1, 2]);
    expect(index.openAt(0)?.since).toBe(5);
    expect(index.openAt(3)).toBeUndefined();
    index.start(1);
    index.start(1);
    index.start(3);
    expect(index.waiting).toBe(2);
    expect(index.at(5).open.map((each) => each.id)).toEqual(["a", "c"]);
    // A tick keeps the list that it got.
    expect(open).toHaveLength(3);
    expect(index.openAt(1)).toBeUndefined();
  });

  it("has copies that do not change each other", () => {
    const index = new OpenIndex();
    index.add([job("a", { deps: ["x"] }), job("b"), job("c", { deps: ["y"] })]);
    index.ship("x", 4);
    const copy = new OpenIndex(index);
    copy.ship("y", 2);
    copy.start(1);
    copy.add([job("d", { deps: ["y", "z"] })]);
    expect(index.opens("z")).toBe(false);
    index.add([job("e", { deps: ["z"] })]);
    index.ship("z", 3);
    const ids = (each: OpenIndex, now: number): string[] => each.at(now).open.map(({ id }) => id);
    expect([copy.opens("z"), copy.waiting, ids(copy, 4)]).toEqual([true, 3, ["a", "c"]]);
    expect([index.waiting, ids(index, 4)]).toEqual([4, ["a", "b", "e"]]);
  });

  it("gives the same open jobs as a read of each dependency of the queue, after each step", async () => {
    const depsArb = fc.array(fc.uniqueArray(fc.nat(11), { maxLength: 3 }), { minLength: 40, maxLength: 40 });
    await fc.assert(
      fc.property(depsArb, fc.array(stepArb, { minLength: 1, maxLength: 30 }), (deps, steps) => {
        const index = new OpenIndex();
        const shipped = new Map<string, number>();
        let waiting: Job[] = [];
        let made = 0;
        let now = 0;
        const add = (count: number): void => {
          // A key that shipped before the job comes is not a dependency of the simulator, so the job does not name it.
          const jobs = Array.from({ length: count }, () => job(`job ${made}`, { since: (made * 5) % 7, deps: (deps[made++ % 40] ?? []).map((key) => `key ${key}`).filter((key) => !shipped.has(key)) }));
          waiting = [...waiting, ...jobs];
          index.add(jobs);
        };
        add(6);
        for (const step of steps) {
          if (step.kind === "add") add(step.count);
          else if (step.kind === "ship") {
            const key = `key ${step.pick % 12}`;
            if (!shipped.has(key)) {
              shipped.set(key, now + step.delay);
              index.ship(key, now + step.delay);
            }
          } else {
            const open = index.at(now).open;
            const picked = open[step.pick % Math.max(1, open.length)];
            if (picked !== undefined) {
              index.start(index.at(now).places[open.indexOf(picked)] as number);
              waiting = waiting.filter((each) => each.id !== picked.id);
            }
          }
          now += 1;
          const state = { ...emptyState({ queues: [{ id: "work", share: 1 }], spill: null }, []), waiting };
          expect(index.at(now).open).toEqual(openJobs(state, now, shipped));
          expect(index.waiting).toBe(waiting.length);
        }
      }),
    );
  });
});

describe("the work of one run", () => {
  const COUNT = 200;
  const input: SimulationInput = {
    jobs: Array.from({ length: COUNT }, (_, k) => ({ id: `job ${k}`, size: 1 + (k % 5) / 4, queue: `queue ${k % 6}`, priority: k % 4, ...(k % 4 === 3 ? { deps: [`job ${k - 1}`, `job ${k - 2}`] } : {}) })),
    tree: { queues: Array.from({ length: 6 }, (_, k) => ({ id: `queue ${k}`, share: 1 + k })), spill: null },
    workers: 3,
    horizonDays: 30,
    policy: { kind: "multiqueue" },
    runs: 1,
    seed: 1,
    worthOf: [],
  };

  it("has a tree with the queues of the load", () => {
    expect(simulationTree(input).queues).toHaveLength(6);
  });

  it.each(["multiqueue", "strict-priority", "fifo"])("reads the dependencies of each job one time for all runs, and the needs of no job, with the policy %s", (kind) => {
    const reads = { deps: 0, needs: 0 };
    // Each walk of a list reads its iterator or its map. Each read of the entries of an object calls the trap `ownKeys`.
    const counted = (deps: readonly string[]): readonly string[] => new Proxy(deps, { get: (target, key) => (key === Symbol.iterator && reads.deps++, Reflect.get(target, key)) });
    const needs = new Proxy({ workers: 1 }, { ownKeys: (target) => (reads.needs++, Reflect.ownKeys(target)) });
    const plan = runPlan(input);
    const jobs = plan.jobs.map((each) => ({ ...each, job: { ...each.job, needs, deps: counted(each.job.deps) } }));
    const index = new OpenIndex();
    index.add(jobs.map((each) => each.job));
    for (const seed of [7, 8, 9]) {
      const { base } = runOnce({ ...plan, jobs, index }, seed, resolvePolicy({ kind }, POLICIES));
      expect(base.starts.filter((start) => start !== undefined).length).toBeGreaterThan(30);
    }
    // The index of the plan reads the dependencies. Each run starts from a copy of the index.
    expect(reads).toEqual({ deps: COUNT, needs: 0 });
  });
});
