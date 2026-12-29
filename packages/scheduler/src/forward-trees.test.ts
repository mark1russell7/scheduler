/** The tests of the forward run with groups of jobs and with nested jobs. */
import { random, seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { forwardCase, HOUR } from "../test/forward-inputs.ts";
import { forwardProblems, forwardRun, type ForwardInput, type ForwardRun } from "./forward.ts";
import { stateProblems, type Job, type RunningJob } from "./model.ts";
import { planPicks } from "./picks.ts";
import { stateAt } from "./state-at.ts";
import { policyTable } from "./table.ts";

const T = Date.parse("2099-01-05T12:00:00Z");
const POLICY = { kind: "fifo" };

/** This function gives a waiting job that needs one lane, or no lane for a nested job. */
function job(id: string, size: number, extra: Partial<Job> = {}): Job {
  return { id, queue: "a", size, needs: extra.parent === undefined ? { lanes: 1 } : {}, deps: [], priority: 1, affinity: null, since: T, ...extra };
}

/** This function gives the input of a run with lanes. */
function input(waiting: readonly Job[], lanes: ForwardInput["lanes"] & {}, extra: Partial<ForwardInput> = {}, running: readonly RunningJob[] = []): ForwardInput {
  return {
    state: { resources: [{ id: "lanes", capacity: lanes.lanes.length }], tree: { queues: [{ id: "a", share: 1 }], spill: null }, waiting, running, ended: [], warm: [], seed: 0, ticks: 0 },
    policy: POLICY,
    start: T,
    horizonMs: 24 * HOUR,
    unitMs: HOUR,
    lanes,
    ...extra,
  };
}

const lanes = (...ids: string[]): ForwardInput["lanes"] & {} => ({ resource: "lanes", lanes: ids.map((id) => ({ id })) });

/** This function gives the job, the lane and the start and end in hours of each pick. */
function hours(run: ForwardRun): (readonly [string, string | null, number, number])[] {
  return run.picks.map((pick) => [pick.job, pick.lane, (pick.start - T) / HOUR, (pick.end - T) / HOUR] as const);
}

describe("a group in a forward run with lanes", () => {
  it("takes one free lane for each of its jobs at the same time", () => {
    const run = forwardRun(input([job("a", 1), job("g1", 2, { group: "g" }), job("g2", 3, { group: "g" }), job("y", 1)], lanes("L1", "L2", "L3")));
    expect(hours(run)).toEqual([["a", "L1", 0, 1], ["g1", "L2", 0, 2], ["g2", "L3", 0, 3], ["y", "L1", 1, 2]]);
  });

  it("waits until there is a free lane for each of its jobs, and other jobs take the free lane", () => {
    const run = forwardRun(input([job("a", 2), job("g1", 1, { group: "g" }), job("g2", 1, { group: "g" }), job("y", 1)], lanes("L1", "L2")));
    expect(hours(run)).toEqual([["a", "L1", 0, 2], ["y", "L2", 0, 1], ["g1", "L1", 2, 3], ["g2", "L2", 2, 3]]);
  });

  it("puts each other job of the group on the free lane with its warm key", () => {
    const warm = { resource: "lanes", lanes: [{ id: "L1" }, { id: "L2", warm: "k3" }, { id: "L3", warm: "k2" }] };
    const jobs = [job("g1", 1, { group: "g", affinity: "k1" }), job("g2", 1, { group: "g", affinity: "k2" }), job("g3", 1, { group: "g", affinity: "k3" })];
    expect(hours(forwardRun(input(jobs, warm))).map(([id, lane]) => [id, lane])).toEqual([["g1", "L1"], ["g2", "L3"], ["g3", "L2"]]);
  });

  it("does not start a group with more jobs than lanes", () => {
    const run = forwardRun(input([job("g1", 1, { group: "g" }), job("g2", 1, { group: "g" }), job("x", 1)], lanes("L1")));
    expect(hours(run)).toEqual([["x", "L1", 0, 1]]);
    expect(run.unplanned).toEqual([{ job: "g1", reason: { kind: "horizon" } }, { job: "g2", reason: { kind: "horizon" } }]);
  });
});

describe("nested jobs in a forward run", () => {
  it("runs a nested job inside its parent with no lane, and the parent ends after its last nested job", () => {
    const run = forwardRun(input([job("p", 1), job("n1", 2, { parent: "p" }), job("n2", 1, { parent: "p", deps: ["n1"] }), job("x", 1)], lanes("L1")));
    expect(hours(run)).toEqual([["p", "L1", 0, 3], ["n1", null, 0, 2], ["n2", null, 2, 3], ["x", "L1", 3, 4]]);
    expect(run.ends).toEqual({ p: T + 3 * HOUR, n1: T + 2 * HOUR, n2: T + 3 * HOUR, x: T + 4 * HOUR });
    expect(run.unplanned).toEqual([]);
  });

  it("keeps the planned end of a parent that is after the ends of its nested jobs", () => {
    const run = forwardRun(input([job("p", 5), job("n", 2, { parent: "p" }), job("after", 1, { deps: ["p"] })], lanes("L1", "L2")));
    expect(hours(run)).toEqual([["p", "L1", 0, 5], ["n", null, 0, 2], ["after", "L1", 5, 6]]);
  });

  it("moves the ends of all parents of a deep nested job, also when no job waits at the end of the run", () => {
    const run = forwardRun(input([job("p", 1), job("n", 1, { parent: "p" }), job("m", 4, { parent: "n" })], lanes("L1")));
    expect(hours(run)).toEqual([["p", "L1", 0, 4], ["n", null, 0, 4], ["m", null, 0, 4]]);
  });

  it("starts the nested jobs of a job that runs at the start, and moves its planned end", () => {
    const running = [{ job: { ...job("p", 1), needs: {} }, start: T - HOUR }];
    const run = forwardRun(input([job("n", 3, { parent: "p" }), job("x", 1, { deps: ["p"] })], lanes("L1"), { ends: { p: T + HOUR } }, running));
    expect(hours(run)).toEqual([["n", null, 0, 3], ["x", "L1", 3, 4]]);
    expect(run.ends["p"]).toBe(T + 3 * HOUR);
  });

  it("holds a parent to the horizon when a nested job does not start, and gives the reasons", () => {
    const jobs = [job("p", 1), job("n", 1, { parent: "p", deps: ["nowhere"] }), job("after", 1, { deps: ["p"] }), job("q", 1, { deps: ["p"] }), job("inside", 1, { parent: "q" })];
    const run = forwardRun(input(jobs, lanes("L1", "L2")));
    expect(hours(run)).toEqual([["p", "L1", 0, 24]]);
    expect(run.unplanned).toEqual([
      { job: "n", reason: { kind: "outside", jobs: ["nowhere"] } },
      { job: "after", reason: { kind: "late", jobs: ["p"] } },
      { job: "q", reason: { kind: "late", jobs: ["p"] } },
      { job: "inside", reason: { kind: "parent", jobs: ["q"] } },
    ]);
  });

  it("refuses a nested job that needs a lane", () => {
    expect(forwardProblems(input([job("p", 1), job("n", 1, { parent: "p", needs: { lanes: 1 } })], lanes("L1")))).toEqual([
      "The job n runs inside the job p, so it holds no lane and needs 0 of the resource lanes.",
    ]);
  });
});

describe("the readers of a run with nested jobs", () => {
  /** A parent that holds 4 of 8, with two nested jobs. The first takes 3 of the 4, and the second then needs 2 more than the parent has left. */
  const tree: ForwardInput = {
    state: {
      resources: [{ id: "memory", capacity: 8 }],
      tree: { queues: [{ id: "a", share: 1 }], spill: null },
      waiting: [
        job("p", 4, { needs: { memory: 4 }, claim: { memory: 6 } }),
        job("n1", 2, { parent: "p", needs: { memory: 3 } }),
        job("n2", 2, { parent: "p", needs: { memory: 3 } }),
      ],
      running: [], ended: [], warm: [], seed: 0, ticks: 0,
    },
    policy: POLICY,
    start: T,
    horizonMs: 24 * HOUR,
    unitMs: HOUR,
  };

  it("counts the needs that a nested job takes from its parent one time in the use of a resource", () => {
    const [row] = policyTable(tree, [POLICY]);
    // The tree holds 6 for 2 hours and then 4 for 2 hours, of 8 for 4 hours.
    expect(row?.spanMs).toBe(4 * HOUR);
    expect(row?.use["memory"]).toBeCloseTo(20 / 32, 12);
  });

  it("starts the wait of a nested job at the start of its parent", () => {
    const waits = input([job("a", 2), job("p", 1), job("n", 1, { parent: "p" })], lanes("L1"));
    // The jobs wait for 0, 2 and 0 hours.
    expect(policyTable(waits, [POLICY])[0]?.waits).toMatchObject({ count: 3, max: 2 * HOUR, mean: (2 / 3) * HOUR });
    const plan = planPicks({ ...waits, horizonMs: 24 * HOUR });
    expect(plan.picks.map((pick) => [pick.job, pick.worker, (pick.since - T) / HOUR])).toEqual([["a", "L1", 0], ["p", "L1", 0], ["n", null, 2]]);
    // The parent and its nested job run at the same time, and the nested job has no worker.
    expect(stateAt(plan, T + 2.5 * HOUR).counts).toEqual({ backlog: 0, queue: 0, worker: 2, done: 1 });
  });
});

/** This function puts some waiting jobs of a seeded input in groups and some in a parent. It keeps only the changes that leave a good input. */
function treeCase(index: number): ForwardInput {
  const r = random(seedOf("forward trees")).fork(`case ${index}`);
  let current = forwardCase(index);
  const change = (id: string, extra: Partial<Job>): void => {
    const waiting = current.state.waiting.map((each) => (each.id === id ? { ...each, ...extra } : each));
    const next = { ...current, state: { ...current.state, waiting } };
    if (forwardProblems(next).length === 0) current = next;
  };
  const { waiting, running } = current.state;
  const hosts = [...running.map((run) => run.job.id), ...waiting.map((each) => each.id)];
  for (const each of waiting) {
    if (r.chance(0.3)) change(each.id, { parent: r.pick(hosts), needs: {} });
    else if (r.chance(0.3)) change(each.id, { group: r.pick(["g1", "g2"]), queue: waiting[0]?.queue ?? each.queue });
  }
  return current;
}

describe("the laws of a forward run with groups and nested jobs", () => {
  it("keeps each law on seeded inputs", async () => {
    const seen = { groups: 0, nested: 0, moved: 0 };
    await fc.assert(
      fc.property(fc.nat({ max: 100_000 }).map(treeCase), (each) => {
        const run = forwardRun(each);
        const waiting = new Map(each.state.waiting.map((item) => [item.id, item]));
        const picks = new Map(run.picks.map((pick) => [pick.job, pick]));
        expect([...picks.keys(), ...run.unplanned.map((item) => item.job)].sort()).toEqual([...waiting.keys()].sort());
        // The running jobs of the last state are a good state. Their dependencies ended, and some of them are not in the state.
        expect(stateProblems({ ...run.state, waiting: [], running: run.state.running.map((item) => ({ ...item, job: { ...item.job, deps: [] } })) })).toEqual([]);
        const starts = new Map([...each.state.running.map((item) => [item.job.id, item.start] as const), ...run.picks.map((pick) => [pick.job, pick.start] as const)]);
        const busy = new Map<string, number>();
        for (const pick of run.picks) {
          const item = waiting.get(pick.job) as Job;
          expect(run.ends[pick.job]).toBe(pick.end);
          for (const dep of item.deps) expect(run.ends[dep] ?? each.outside?.[dep] ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(pick.start);
          if (item.parent === undefined) {
            // A lane runs one job of the top level at a time.
            expect(pick.lane).not.toBeNull();
            expect(pick.start).toBeGreaterThanOrEqual(busy.get(pick.lane ?? "") ?? each.start);
            busy.set(pick.lane ?? "", pick.end);
          } else {
            seen.nested += 1;
            expect(pick.lane).toBeNull();
            expect(pick.start).toBeGreaterThanOrEqual(starts.get(item.parent) ?? Number.POSITIVE_INFINITY);
            expect(pick.end).toBeLessThanOrEqual(run.ends[item.parent] ?? Number.NEGATIVE_INFINITY);
          }
          // The end of a job is its own end, the last end of its nested jobs, or the horizon when a nested job does not start.
          const own = pick.start + (item.size as number) * HOUR;
          const inside = [...waiting.values()].filter((other) => other.parent === pick.job);
          const last = Math.max(own, ...inside.map((other) => picks.get(other.id)?.end ?? run.horizonEnd));
          if (last > own) seen.moved += 1;
          expect(pick.end).toBe(last);
          // The jobs of a group start at the same time.
          const group = item.group === undefined ? [] : [...waiting.values()].filter((other) => other.group === item.group);
          if (group.length > 1) seen.groups += 1;
          for (const other of group) expect(picks.get(other.id)?.start).toBe(pick.start);
        }
      }),
      { numRuns: 200, seed: seedOf("forward trees laws") },
    );
    // The seeded inputs have each kind of job.
    expect(Math.min(seen.groups, seen.nested, seen.moved)).toBeGreaterThan(40);
  });
});
