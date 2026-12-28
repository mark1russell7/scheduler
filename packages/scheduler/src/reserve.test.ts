/**
 * The reserve of a job: room above the capacity that this job and the jobs inside it can use, for example at a forced start.
 */
import { describe, expect, it } from "vitest";
import { emptyState, stateProblems, type Job, type QueueTree, type RunningJob, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import type { PolicySpec } from "./policy.ts";
import { tick } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const ONE: QueueTree = { queues: [{ id: "q", share: 1 }], spill: null };

const job = (id: string, room: number, extra: Partial<Job> = {}): Job => ({ id, queue: "q", size: MINUTE, needs: { memory: room }, deps: [], priority: 0, affinity: null, since: T, ...extra });
const run = (id: string, room: number, extra: Partial<Job> = {}): RunningJob => ({ job: job(id, room, { since: T - MINUTE, ...extra }), start: T - MINUTE });
const state = (waiting: readonly Job[], running: readonly RunningJob[] = [], extra: Partial<SchedulerState> = {}): SchedulerState => ({ ...emptyState(ONE, [{ id: "memory", capacity: 10 }]), waiting, running, ...extra });

/** This function gives the ids of the picks of one tick. */
function order(before: SchedulerState, policy: PolicySpec = { kind: "fifo" }): string[] {
  expect(stateProblems(before)).toEqual([]);
  const { picks, state: after } = tick(before, policy, T);
  expect(stateProblems(after)).toEqual([]);
  return picks.map((pick) => pick.job);
}

/** The run holds 9 of the 10 units. The forced job needs 5 units, and 4 of them can come from its reserve. */
const FULL = run("full", 9);
const FORCED = job("forced", 5, { reserve: { memory: 4 } });

describe("the reserve of a job", () => {
  it.each([...POLICIES.keys()])("starts a job in its reserve under the policy %s, and the same job with no reserve waits", (kind) => {
    expect(order(state([FORCED], [FULL]), { kind })).toEqual(["forced"]);
    expect(order(state([job("forced", 5)], [FULL]), { kind })).toEqual([]);
    expect(order(state([job("forced", 5, { reserve: { memory: 3 } })], [FULL]), { kind })).toEqual([]);
  });

  it("does not give the reserve to another job", () => {
    expect(order(state([FORCED, job("other", 1)], [FULL]))).toEqual(["forced"]);
    expect(order(state([job("other", 1, { since: T - 1 }), FORCED], [FULL]))).toEqual(["other"]);
    // After the forced start the free amount is below 0, so each other job waits until the room is there again.
    const forced = { job: FORCED, start: T };
    expect(order(state([job("other", 1)], [FULL, forced]))).toEqual([]);
    expect(order(state([job("other", 5)], [forced]))).toEqual(["other"]);
  });

  it("shares one room between two jobs with a reserve", () => {
    expect(order(state([FORCED, job("second", 4, { reserve: { memory: 4 } })], [FULL]))).toEqual(["forced"]);
  });

  it("lets a job above the capacity start, up to the capacity with its reserve", () => {
    expect(order(state([job("large", 14, { reserve: { memory: 4 } })]))).toEqual(["large"]);
    expect(order(state([job("large", 15, { reserve: { memory: 4 } })]))).toEqual([]);
  });

  it("is also for the jobs inside the job", () => {
    const forced = { job: { ...FORCED, claim: { memory: 5 }, needs: { memory: 1 } }, start: T };
    expect(order(state([job("inner", 5, { parent: "forced" })], [FULL, forced]))).toEqual(["inner"]);
  });

  it("is for a nested job too, when the claim of the job is not above its needs", () => {
    const parent = run("parent", 1, { claim: { memory: 8 } });
    const inner = (extra: Partial<Job>): SchedulerState => state([job("inner", 5, { parent: "parent", ...extra })], [run("full", 8), parent]);
    expect(order(inner({}))).toEqual([]);
    expect(order(inner({ reserve: { memory: 4 } }))).toEqual(["inner"]);
    expect(order(inner({ reserve: { memory: 4 }, claim: { memory: 5 } }))).toEqual(["inner"]);
    expect(order(inner({ reserve: { memory: 4 }, claim: { memory: 6 } }))).toEqual([]);
  });

  it("starts no job that can make a deadlock: a larger claim stays in the safe order", () => {
    // The tree a holds all the memory and 1 of the 2 cores. When it gives 1 unit back and needs it again, the forced job must not wait for its core.
    const resources = [{ id: "memory", capacity: 4 }, { id: "cores", capacity: 2 }];
    const a = run("a", 4, { needs: { memory: 4, cores: 1 } });
    const forced = (claim: Readonly<Record<string, number>>): SchedulerState => state([job("forced", 1, { reserve: { memory: 1 }, claim })], [a], { resources });
    expect(order(forced({ memory: 1 }))).toEqual(["forced"]);
    expect(order(forced({ memory: 1, cores: 1 }))).toEqual(["forced"]);
    expect(order(forced({ memory: 1, cores: 2 }))).toEqual([]);
  });

  it("gives a group the smallest reserve of its jobs", () => {
    const group = (first: number, second: number): Job[] => [job("g1", 3, { group: "g", reserve: { memory: first } }), job("g2", 2, { group: "g", reserve: { memory: second } })];
    expect(order(state(group(4, 4), [FULL]))).toEqual(["g1", "g2"]);
    expect(order(state(group(4, 3), [FULL]))).toEqual([]);
    expect(order(state([job("g1", 3, { group: "g", reserve: { memory: 4 } }), job("g2", 2, { group: "g" })], [FULL]))).toEqual([]);
  });

  it("counts for the reservation of the state: the reserved job holds only the room that its reserve does not give", () => {
    // The reserved job needs 13 units and has a reserve of 4, so 9 of the 10 units stay for it. The run holds 1 unit until its end.
    const reserved = (reserve: number): Job => job("first", 13, { since: T - 10 * MINUTE, reserve: { memory: reserve } });
    const before = (reserve: number, room: number): SchedulerState => state([reserved(reserve), job("late", room)], [run("small", 1)], { reservation: { afterMs: 0 } });
    expect(order(before(4, 1))).toEqual(["first"]);
    expect(order(state([reserved(4), job("late", 1)], [run("small", 2)], { reservation: { afterMs: 0 } }))).toEqual([]);
    expect(order(state([reserved(5), job("late", 1)], [run("small", 3)], { reservation: { afterMs: 0 } }))).toEqual([]);
  });

  it("gives the hold of the backfill the room of the reserve", () => {
    // The first job needs 12 units and has a reserve of 4, so 8 units of the capacity are enough. The end of the run frees them.
    const head = (reserve?: number): Job => job("head", 12, { since: T - 5 * MINUTE, ...(reserve === undefined ? {} : { reserve: { memory: reserve } }) });
    const long = (room: number): Job => job("long", room, { size: 100 * MINUTE });
    for (const policy of [{ kind: "backfill", params: { unitMs: 1 } }, { kind: "lease-queue" }]) {
      expect([policy.kind, order(state([head(4), long(2)], [run("run", 7)]), policy)]).toEqual([policy.kind, ["long"]]);
      expect([policy.kind, order(state([head(4), long(3)], [run("run", 7)]), policy)]).toEqual([policy.kind, []]);
    }
    // The conservative plan has the full claim of the first job, so only a job that ends before it starts.
    const plan: PolicySpec = { kind: "conservative-backfill", params: { unitMs: 1 } };
    const owner = { ...run("run", 7), job: { ...run("run", 7).job, size: 11 * MINUTE } };
    expect(order(state([head(4), long(2)], [owner]), plan)).toEqual([]);
    expect(order(state([head(4), job("late", 2, { size: 10 * MINUTE })], [owner]), plan)).toEqual(["late"]);
    expect(order(state([head(4), job("late", 2, { size: 10 * MINUTE + 1 })], [owner]), plan)).toEqual([]);
  });

  it("is a record of amounts of known resources", () => {
    expect(stateProblems(state([job("j", 1, { reserve: { disk: 1 } })]))).toEqual(["The reserve of the job j names the unknown resource disk."]);
    expect(stateProblems(state([job("j", 1, { reserve: { memory: -1 } })]))).toEqual(["The reserve of the job j has an amount of memory that is not a finite number of 0 or more."]);
  });
});
