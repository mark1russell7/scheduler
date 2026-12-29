import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { explain } from "./explain.ts";
import { emptyState, stateProblems, type Job, type QueueTree, type Resource, type SchedulerState } from "./model.ts";
import { policyRegistry, type PolicyDefinition } from "./policy.ts";
import { applyEvent } from "./replay.ts";
import { readyJobs, tick } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;

const TREE: QueueTree = { queues: [{ id: "q", share: 1 }], spill: null };
const MEM = (capacity: number): readonly Resource[] => [{ id: "mem", capacity }];
const job = (id: string, mem: number, extra: Partial<Job> = {}): Job => ({ id, queue: "q", size: 1, needs: { mem }, deps: [], priority: 1, affinity: null, since: T, ...extra });
const run = (item: Job, start: number = T): { readonly job: Job; readonly start: number } => ({ job: item, start });
const state = (capacity: number, extra: Partial<SchedulerState> = {}): SchedulerState => ({ ...emptyState(TREE, MEM(capacity)), ...extra });
const FIRST: PolicyDefinition = { kind: "first", params: [], next: (view) => (view.ready[0] === undefined ? null : { job: view.ready[0].id }) };
const REGISTRY = policyRegistry([FIRST]);
const started = (before: SchedulerState, now: number = T): string[] => tick(before, { kind: "first" }, now, REGISTRY).picks.map((pick) => pick.job);

describe("the checks of nested jobs and claims", () => {
  it("finds a bad parent, a bad claim and a bad reservation rule", () => {
    const waiting = [
      job("lost", 1, { parent: "nobody" }),
      job("self", 1, { parent: "self" }),
      job("blank", 1, { parent: " " }),
      job("small", 2, { claim: { mem: 1 } }),
      job("odd", 1, { claim: { disk: 1, mem: Number.NaN } }),
      job("flat", 1, { claim: 5 as unknown as Record<string, number> }),
    ];
    expect(stateProblems(state(8, { waiting, reservation: { afterMs: -1 } }))).toEqual([
      "The job lost runs inside the job nobody, which does not run or wait.",
      "The job self runs inside itself.",
      "The job blank has a parent that is not an id.",
      "The job small claims less mem than it needs.",
      "The job odd claims the unknown resource disk.",
      "The job odd claims an amount of mem that is not a finite number of 0 or more.",
      "The job flat has a claim that is not a record of amounts.",
      "The reservation rule needs a wait of 0 or more milliseconds.",
    ]);
  });

  it("finds a running job whose parent waits, a loop of parents and a cycle of waits through a parent", () => {
    const parent = job("p", 1);
    const waiting = [parent, job("a", 1, { parent: "b" }), job("b", 1, { parent: "a" }), job("child", 1, { parent: "outer", deps: ["outer"] })];
    const running = [run(job("c", 1, { parent: "p" })), run(job("outer", 1))];
    expect(stateProblems(state(8, { waiting, running }))).toEqual([
      "The job c runs, but its parent p does not run.",
      "The parents of the job a make a loop.",
      "The jobs child, outer wait for each other through their parents.",
    ]);
  });

  it("refuses a submit that makes a cycle of waits through a parent, and names the jobs of the cycle", () => {
    const base = state(8, { waiting: [job("p", 1), job("after", 1, { deps: ["p"] }), job("free", 1)] });
    const submit = (item: Job) => (): SchedulerState => applyEvent(base, { type: "submit", at: T, job: item });
    expect(submit(job("c", 1, { parent: "p", deps: ["p"] }))).toThrow(new RangeError("The jobs c, p wait for each other through their parents."));
    expect(submit(job("c", 1, { parent: "p", deps: ["free", "after"] }))).toThrow(new RangeError("The jobs after, c, p wait for each other through their parents."));
    // The same dependencies are good for a job of the top level and for a nested job that does not wait for its parent.
    expect(stateProblems(submit(job("c", 1, { deps: ["after"] }))())).toEqual([]);
    expect(stateProblems(submit(job("c", 1, { parent: "p", deps: ["free"] }))())).toEqual([]);
    // A running parent ends after its nested job, so the cycle is there too.
    const running = state(8, { running: [run(job("p", 1))], waiting: [job("after", 1, { deps: ["p"] })] });
    expect(() => applyEvent(running, { type: "submit", at: T, job: job("c", 1, { parent: "p", deps: ["after"] }) })).toThrow(new RangeError("The jobs after, c, p wait for each other through their parents."));
    // A cycle that the state has already is not a problem of the new job.
    const old = state(8, { waiting: [job("x", 1), job("y", 1, { parent: "x", deps: ["x"] }), job("p", 1), job("free", 1)] });
    expect(applyEvent(old, { type: "submit", at: T, job: job("c", 1, { parent: "p", deps: ["free"] }) }).waiting).toHaveLength(5);
  });

  it("accepts a nested submit exactly when the state with the job has no problem", async () => {
    const pick = fc.nat({ max: 9 });
    const itemArb = fc.record({ parent: fc.option(pick, { nil: undefined }), deps: fc.array(pick, { maxLength: 2 }), group: fc.option(fc.nat({ max: 1 }), { nil: undefined, freq: 3 }), runs: fc.boolean() });
    let refused = 0;
    await fc.assert(
      fc.property(fc.array(itemArb, { minLength: 2, maxLength: 10, size: "max" }), (items) => {
        let now = state(8);
        items.forEach((item, index) => {
          const known = (at: number): string | undefined => (index === 0 ? undefined : `n${at % index}`);
          const ids = new Set([...now.waiting.map((each) => each.id), ...now.running.map((each) => each.job.id)]);
          const parent = item.parent === undefined ? undefined : known(item.parent);
          const deps = [...new Set(item.deps.flatMap((at) => known(at) ?? []))].filter((id) => ids.has(id));
          const next = job(`n${index}`, 1, { deps, ...(parent === undefined || !ids.has(parent) ? {} : { parent }), ...(item.group === undefined ? {} : { group: `g${item.group}` }) });
          const problems = stateProblems({ ...now, waiting: [...now.waiting, next] });
          if (problems.length > 0) {
            refused += 1;
            expect(() => applyEvent(now, { type: "submit", at: T, job: next })).toThrow(new RangeError(problems.join(" ")));
            return;
          }
          now = applyEvent(now, { type: "submit", at: T, job: next });
          expect(stateProblems(now)).toEqual([]);
          // A job with no wait starts at once, so a later submit also sees running parents.
          const running = new Set(now.running.map((each) => each.job.id));
          if (item.runs && deps.length === 0 && next.group === undefined && (next.parent === undefined || running.has(next.parent))) {
            now = { ...now, waiting: now.waiting.filter((each) => each.id !== next.id), running: [...now.running, run(next)] };
          }
        });
      }),
      { seed: 22, numRuns: 400 },
    );
    expect(refused).toBeGreaterThan(50);
  });

  it("finds no problem in a good state with nested jobs and claims", () => {
    const running = [run(job("p", 2, { claim: { mem: 5 } }))];
    const waiting = [job("c", 3, { parent: "p", claim: { mem: 3 } }), job("g", 1, { parent: "c" })];
    expect(stateProblems(state(8, { running, waiting, reservation: { afterMs: MINUTE } }))).toEqual([]);
  });
});

describe("the tick with nested jobs", () => {
  it("starts a nested job inside the unused needs of its parent, also when no room is free", () => {
    const before = state(4, { running: [run(job("p", 4))], waiting: [job("c", 3, { parent: "p" }), job("other", 1)] });
    expect(started(before)).toEqual(["c"]);
  });

  it("takes the rest above the unused needs of the parent from the free room", () => {
    const before = state(6, { running: [run(job("p", 4, { claim: { mem: 6 } }))], waiting: [job("big", 7, { parent: "p" }), job("c", 6, { parent: "p" })] });
    expect(explain(before, T).waits[0]?.reasons).toEqual([
      { kind: "capacity", resource: "mem", claim: 7, capacity: 6 },
      { kind: "room", resource: "mem", amount: 3, free: 2 },
    ]);
    expect(started(before)).toEqual(["c"]);
  });

  it("starts a nested job only while its parent runs", () => {
    const before = state(8, { waiting: [job("c", 1, { parent: "p" }), job("p", 2)] });
    expect(readyJobs(before).map((item) => item.id)).toEqual(["p"]);
    // The parent starts in the tick, and then its nested job starts in the same tick.
    expect(started(before)).toEqual(["p", "c"]);
  });

  it("holds a second tree back when its start leaves no safe order", () => {
    const tree = (id: string): Job => job(id, 3, { claim: { mem: 6 } });
    const before = state(8, { waiting: [tree("t0"), tree("t1")] });
    expect(started(before)).toEqual(["t0"]);
    const after = tick(before, { kind: "first" }, T, REGISTRY).state;
    expect(explain(after, T).waits).toEqual([{ job: "t1", reasons: [{ kind: "safe-order" }] }]);
  });
});

describe("the reservation of a large job (R7)", () => {
  // The case of 12-11 (headroom h290): a worker holds 2000, a sweep of 1024 waits, and the free room is 900.
  const worker = job("worker", 2000, { claim: { mem: 2500 } });
  const sweep = job("sweep", 1024, { since: T - 20 * MINUTE });
  const base = (waiting: readonly Job[]): SchedulerState => state(2900, { running: [run(worker)], waiting: [sweep, ...waiting], reservation: { afterMs: 10 * MINUTE } });

  it("holds the room of the sweep from a new job of the top level", () => {
    const before = base([job("small", 500)]);
    expect(started(before)).toEqual([]);
    const answer = explain(before, T);
    expect(answer.reservation).toBe("sweep");
    expect(answer.waits).toEqual([
      { job: "sweep", reasons: [{ kind: "room", resource: "mem", amount: 1024, free: 900 }] },
      { job: "small", reasons: [{ kind: "reservation", job: "sweep" }] },
    ]);
  });

  it("does not hold back a nested job of a running job, so the worker ends and the sweep starts", () => {
    const before = base([job("build", 2500, { parent: "worker" }), job("small", 500)]);
    expect(started(before)).toEqual(["build"]);
    let after = tick(before, { kind: "first" }, T, REGISTRY).state;
    after = applyEvent(applyEvent(after, { type: "end", at: T + MINUTE, job: "build" }), { type: "end", at: T + MINUTE, job: "worker" });
    expect(started(after, T + MINUTE)).toEqual(["sweep", "small"]);
  });

  it("does not hold back a job that a nested job waits for", () => {
    const before = base([job("inner", 0, { parent: "worker", deps: ["lint"] }), job("lint", 100)]);
    expect(started(before)).toEqual(["lint"]);
  });

  it("gives no reservation to a job before its wait, or to a job above the capacity", () => {
    expect(explain({ ...base([]), waiting: [{ ...sweep, since: T }] }, T).reservation).toBeNull();
    expect(explain({ ...base([]), waiting: [{ ...sweep, needs: { mem: 4000 } }] }, T).reservation).toBeNull();
  });

  it("lets a job start that takes no room of the claim of the reserved job", () => {
    const before = { ...base([job("io", 0, { needs: { disk: 1 } })]), resources: [...MEM(2900), { id: "disk", capacity: 1 }] };
    expect(started(before)).toEqual(["io"]);
  });
});

describe("the events of nested jobs", () => {
  it("refuses the end of a job before its nested jobs, and the requeue of a job with a running nested job", () => {
    const before = state(8, { running: [run(job("p", 2)), run(job("c", 1, { parent: "p" }))] });
    expect(() => applyEvent(before, { type: "end", at: T, job: "p" })).toThrow("The job p has the nested jobs c. They end first.");
    expect(() => applyEvent(before, { type: "requeue", at: T, job: "p" })).toThrow("They end first.");
    const waiting = state(8, { running: [run(job("p", 2))], waiting: [job("c", 1, { parent: "p" })] });
    expect(() => applyEvent(waiting, { type: "end", at: T, job: "p" })).toThrow("The job p has the nested jobs c.");
    expect(stateProblems(applyEvent(waiting, { type: "requeue", at: T, job: "p" }))).toEqual([]);
  });

  it("refuses a nested job whose parent does not run or wait", () => {
    const before = state(8, { ended: [{ id: "p", queue: "q", start: T, end: T, done: true }] });
    expect(() => applyEvent(before, { type: "submit", at: T, job: job("c", 1, { parent: "p" }) })).toThrow("which does not run or wait");
  });
});

describe("the explain query (R12)", () => {
  it("gives each reason of a wait, the starts of a policy and the graph of the waits", () => {
    const before = state(4, {
      running: [run(job("p", 3))],
      waiting: [job("late", 1, { deps: ["p"] }), job("orphan", 1, { parent: "w" }), job("w", 1), job("huge", 9), job("next", 1)],
      ended: [],
    });
    const answer = explain(before, T, { policy: { kind: "first" }, registry: REGISTRY });
    expect(answer.starts).toEqual(["w", "orphan"]);
    expect(answer.waits).toEqual([
      { job: "late", reasons: [{ kind: "dependency", job: "p" }] },
      { job: "orphan", reasons: [{ kind: "parent", job: "w" }] },
      { job: "w", reasons: [] },
      { job: "huge", reasons: [{ kind: "capacity", resource: "mem", claim: 9, capacity: 4 }, { kind: "room", resource: "mem", amount: 9, free: 1 }] },
      { job: "next", reasons: [{ kind: "policy" }] },
    ]);
    expect(answer.edges).toEqual([
      { from: "late", to: "p", kind: "dependency" },
      { from: "orphan", to: "w", kind: "parent" },
    ]);
    expect(answer.order).toEqual(["p"]);
    expect(answer.cycles).toEqual([]);
    expect(answer.stuck).toEqual(["huge"]);
  });

  it("gives the trees that no safe order reaches after a drop of a capacity", () => {
    const before = state(4, { running: [run(job("a", 2, { claim: { mem: 4 } })), run(job("b", 1))] });
    expect(explain(before, T)).toMatchObject({ order: ["b", "a"], unsafe: [] });
    const dropped = applyEvent(before, { type: "capacity", at: T, resource: "mem", capacity: 3 });
    expect(explain(dropped, T)).toMatchObject({ order: ["b"], unsafe: ["a"] });
  });

  it("refuses a time that is not finite", () => {
    expect(() => explain(state(1), Number.NaN)).toThrow("The time of a query is a finite number.");
  });
});
