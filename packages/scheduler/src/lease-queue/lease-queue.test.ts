import { describe, expect, it } from "vitest";
import { emptyState, stateProblems, type Job, type QueueTree, type RunningJob, type SchedulerState } from "../model.ts";
import { POLICIES } from "../policies.ts";
import { policyProblems, policyRegistry, resolvePolicy, type PolicyParams, type PolicyView } from "../policy.ts";
import { tick } from "../tick.ts";
import { LEASE_QUEUE_POLICY, leaseHoldOf, type LeaseHold } from "./policy.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** The size of a job of an unknown length. */
const UNKNOWN = 365 * 86_400_000;

const ONE: QueueTree = { queues: [{ id: "q", share: 1 }], spill: null };

/** This function gives a job that needs `room` units of memory. It came `waited` milliseconds before the tick. */
const job = (id: string, room: number, waited: number, extra: Partial<Job> = {}): Job => ({ id, queue: "q", size: 5 * MINUTE, needs: { memory: room }, deps: [], priority: 0, affinity: null, since: T - waited, ...extra });

/** This function gives a job that started `ran` milliseconds before the tick. */
const run = (id: string, room: number, size: number, ran = 0, extra: Partial<Job> = {}): RunningJob => ({ job: job(id, room, ran + MINUTE, { size, ...extra }), start: T - ran });

const state = (waiting: readonly Job[], running: readonly RunningJob[] = [], capacity = 10): SchedulerState => ({ ...emptyState(ONE, [{ id: "memory", capacity }]), waiting, running });

/** This function gives the ids of the picks of one tick. */
function order(before: SchedulerState, params: PolicyParams = {}): string[] {
  expect(stateProblems(before)).toEqual([]);
  return tick(before, { kind: "lease-queue", params }, T).picks.map((pick) => pick.job);
}

/** This function gives the hold of each view of one tick. The tick asks the policy only when a job is ready, so a last small job is always ready. */
function holds(before: SchedulerState): (LeaseHold | undefined)[] {
  const seen: (LeaseHold | undefined)[] = [];
  const { params } = resolvePolicy({ kind: "lease-queue" }, POLICIES);
  const spy = {
    ...LEASE_QUEUE_POLICY,
    kind: "spy",
    next: (view: PolicyView) => {
      seen.push(leaseHoldOf(view, params));
      return LEASE_QUEUE_POLICY.next(view, params);
    },
  };
  const last = job("last", 1, 0, { priority: 99 });
  tick({ ...before, waiting: [...before.waiting, last] }, { kind: "spy" }, T, policyRegistry([spy]));
  return seen;
}

/** The first job of the queue: it needs 8 of the 10 units. The run holds 5 units for 10 more minutes. */
const HEAD = job("head", 8, 2 * MINUTE);
const RUN = run("run", 5, 20 * MINUTE, 10 * MINUTE);

describe("the lease queue policy", () => {
  it("is in the registry of the package, and its default is a good policy", () => {
    expect(POLICIES.get("lease-queue")).toBe(LEASE_QUEUE_POLICY);
    expect(policyProblems({ kind: "lease-queue" }, POLICIES)).toEqual([]);
  });

  describe("the order", () => {
    it("lowers the priority number of a job by 1 for each full step of its wait", () => {
      const young = job("young", 10, 50 * SECOND, { priority: 5 });
      expect(order(state([young, job("old", 10, 3 * MINUTE + 10 * SECOND, { priority: 8 })]))).toEqual(["old"]);
      expect(order(state([young, job("old", 10, 2 * MINUTE + 59 * SECOND, { priority: 8 })]))).toEqual(["young"]);
    });

    it("keeps an urgent job before a job of a long wait", () => {
      const waiting = [job("old", 10, 300 * MINUTE), job("urgent", 10, 0, { priority: -100 })];
      expect(order(state(waiting))).toEqual(["urgent"]);
      expect(order(state(waiting), { urgentMaxPriority: -101 })).toEqual(["old"]);
    });

    it("gives a tie to the earlier job, and then to the lower id", () => {
      expect(order(state([job("b", 10, 10), job("a", 10, 20)]))).toEqual(["a"]);
      expect(order(state([job("b", 10, 10), job("a", 10, 10)]))).toEqual(["a"]);
    });

    it("starts a nested job first, and the hold of the first job does not stop it", () => {
      const nested = job("nested", 4, 0, { parent: "run", size: 100 * MINUTE });
      expect(order(state([HEAD, nested], [RUN]))).toEqual(["nested"]);
    });
  });

  describe("the hold of the first job", () => {
    it("starts at the first end after which the job fits, and its extra room is the rest of the room", () => {
      const [hold] = holds(state([HEAD], [RUN]));
      expect(hold).toEqual({ head: HEAD, time: T + 10 * MINUTE, extra: { memory: 2 } });
    });

    it("lets a later job start when the job ends before the hold", () => {
      const later = (size: number): Job => job("later", 3, MINUTE, { size });
      expect(order(state([HEAD, later(10 * MINUTE)], [RUN]))).toEqual(["later"]);
      expect(order(state([HEAD, later(10 * MINUTE + 1)], [RUN]))).toEqual([]);
    });

    it("lets long jobs start in the extra room, and each one takes its part", () => {
      const long = (id: string, room: number, waited: number): Job => job(id, room, waited, { size: 60 * MINUTE });
      expect(order(state([HEAD, long("a", 1, 50), long("b", 2, 40), long("c", 1, 30)], [RUN]))).toEqual(["a", "c"]);
    });

    it("comes after the wait of the param, and an urgent job gets it at once", () => {
      const later = job("later", 3, 0, { size: 60 * MINUTE });
      expect(order(state([job("head", 8, MINUTE), later], [RUN]))).toEqual(["later"]);
      expect(order(state([job("head", 8, MINUTE + 1), later], [RUN]))).toEqual([]);
      expect(order(state([job("head", 8, 0, { priority: -100 }), later], [RUN]))).toEqual([]);
    });

    it("lets a job of an unknown length start only while the first job waited a short time", () => {
      const unknown = (room: number): Job => job("unknown", room, 0, { size: UNKNOWN });
      const head = (waited: number, priority = 0): Job => job("head", 8, waited, { priority });
      expect(order(state([head(10 * MINUTE), unknown(3)], [RUN]))).toEqual(["unknown"]);
      expect(order(state([head(10 * MINUTE + 1), unknown(3)], [RUN]))).toEqual([]);
      expect(order(state([head(10 * MINUTE + 1), unknown(2)], [RUN]))).toEqual(["unknown"]);
      // The param tells the length from which a length is unknown.
      expect(order(state([head(10 * MINUTE), job("long", 3, 0, { size: 60 * MINUTE })], [RUN]))).toEqual([]);
      expect(order(state([head(10 * MINUTE), job("long", 3, 0, { size: 60 * MINUTE })], [RUN]), { unknownMs: 60 * MINUTE })).toEqual(["long"]);
      // An urgent first job does not let it pass.
      expect(order(state([head(0, -100), unknown(3)], [RUN]))).toEqual([]);
    });

    it("is only for the first job of the queue at the start of the tick", () => {
      const waiting = [job("first", 2, 5 * MINUTE), job("second", 8, 4 * MINUTE), job("third", 3, MINUTE, { size: 60 * MINUTE })];
      expect(order(state(waiting, [RUN]))).toEqual(["first", "third"]);
      expect(new Set(holds(state(waiting, [RUN])))).toEqual(new Set([undefined]));
    });

    it("does not come from a job above the capacity", () => {
      const waiting = [job("above", 11, 5 * MINUTE), job("later", 3, 0, { size: 60 * MINUTE })];
      expect(order(state(waiting, [RUN]))).toEqual(["later"]);
      expect(holds(state(waiting, [RUN]))[0]).toBeUndefined();
    });

    it("counts only the room that the end of a running job gives back", () => {
      // The nested job took 4 of the 5 units of the run, and it stays for 60 more minutes.
      const nested = run("nested", 4, 60 * MINUTE, 0, { parent: "run" });
      const [hold] = holds(state([HEAD], [RUN, { ...nested, start: T - MINUTE }]));
      expect(hold?.time).toBe(T + 59 * MINUTE);
    });

    it("has no start when a blocked nested job keeps a part of the room, and then a short job passes", () => {
      // The nested job waits for a slot, and it keeps 1 of the 4 free units. So the 10 units of the first job are free at no end.
      const nested = job("nested", 3, MINUTE, { parent: "run", needs: { memory: 3, slot: 2 } });
      const head = job("head", 10, 2 * MINUTE);
      const parent = run("run", 2, 20 * MINUTE, 10 * MINUTE, { needs: { memory: 2, slot: 1 } });
      const other = (ran: number): RunningJob => run("other", 4, 30 * MINUTE, ran, { needs: { memory: 4, slot: 1 } });
      const before = (later: Job, ran = MINUTE): SchedulerState => ({ ...state([nested, head, later], [parent, other(ran)]), resources: [{ id: "memory", capacity: 10 }, { id: "slot", capacity: 2 }] });
      const long = job("long", 1, 0, { size: 60 * MINUTE });
      expect(holds(before(long))[0]).toEqual({ head, time: undefined, extra: {} });
      expect(order(before(job("short", 1, 0, { size: 10 * MINUTE })))).toEqual(["short"]);
      expect(order(before(job("short", 1, 0, { size: 10 * MINUTE })), { backfillMs: 10 * MINUTE - 1 })).toEqual([]);
      // The job that passed the first job holds 4 units already. That is more than the 3 units that the queue cannot order.
      expect(order(before(long))).toEqual([]);
      // When that job started before the first job came, no job passed yet.
      expect(order(before(long, 3 * MINUTE))).toEqual(["long"]);
    });
  });

  it("starts the jobs of a group together, at the place of its first job", () => {
    const group = [job("g1", 3, 3 * MINUTE, { group: "g" }), job("g2", 3, 0, { group: "g" })];
    const single = job("single", 5, MINUTE);
    expect(order(state([single, ...group]))).toEqual(["g1", "g2"]);
    expect(order(state([single, ...group], [], 11))).toEqual(["g1", "g2", "single"]);
  });
});
