import { describe, expect, it } from "vitest";
import { emptyState, queuePaths, stateProblems, type Job, type QueueTree, type Resource, type SchedulerState } from "./model.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");

/** A tree with one queue of jobs and one queue of two child queues. */
const TREE: QueueTree = {
  queues: [
    { id: "a", share: 1 },
    { id: "g", share: 2, queues: [{ id: "g.x", share: 3 }, { id: "g.y", share: 1 }], spill: "g.y" },
  ],
  spill: "a",
};
const RESOURCES: readonly Resource[] = [{ id: "cpu", capacity: 4 }, { id: "mem", capacity: 1024 }];

const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "a", size: 1, needs: { cpu: 1 }, deps: [], priority: 2, affinity: null, since: T, ...extra });
const state = (extra: Partial<SchedulerState> = {}): SchedulerState => ({ ...emptyState(TREE, RESOURCES), ...extra });

describe("the state of a scheduler", () => {
  it("makes a state with no job", () => {
    expect(emptyState(TREE, RESOURCES)).toEqual({ resources: RESOURCES, tree: TREE, waiting: [], running: [], ended: [], warm: [], seed: 0, ticks: 0 });
    expect(emptyState(TREE, RESOURCES, 7).seed).toBe(7);
    expect(stateProblems(emptyState(TREE, RESOURCES, 7))).toEqual([]);
  });

  it("is plain data: a state from JSON is the same state", () => {
    const full = state({
      waiting: [job("w", { deps: ["e"], size: { family: "recorded", values: [1, 2, 5] }, affinity: "key/one" })],
      running: [{ job: job("r", { queue: "g.x", needs: { cpu: 2, mem: 512 } }), start: T }],
      ended: [{ id: "e", queue: "g.y", start: T - 10, end: T, done: true }],
      warm: ["key/one"],
    });
    expect(JSON.parse(JSON.stringify(full))).toEqual(full);
    expect(stateProblems(full)).toEqual([]);
  });

  it("gives the path of each queue that holds jobs", () => {
    expect([...queuePaths(TREE)]).toEqual([
      ["a", ["a"]],
      ["g.x", ["g", "g.x"]],
      ["g.y", ["g", "g.y"]],
    ]);
    // An id that occurs two times: the first queue keeps the id.
    const twice: QueueTree = { queues: [{ id: "a", share: 1 }, { id: "g", share: 1, queues: [{ id: "a", share: 1 }, { id: "b", share: 1 }] }], spill: null };
    expect([...queuePaths(twice)]).toEqual([
      ["a", ["a"]],
      ["b", ["g", "b"]],
    ]);
  });

  it("finds the problems of the resources", () => {
    const resources = [{ id: "", capacity: 1 }, { id: "cpu", capacity: 1 }, { id: "cpu", capacity: -1 }, { id: "mem", capacity: Number.NaN }];
    expect(stateProblems(state({ resources }))).toEqual([
      "A resource needs an id.",
      "The resource cpu is in the list two times.",
      "The resource cpu needs a capacity of 0 or more.",
      "The resource mem needs a capacity of 0 or more.",
    ]);
  });

  it("finds the problems of the tree of the queues, on each level", () => {
    const tree: QueueTree = {
      queues: [
        { id: "a", share: 1, spill: "a" },
        { id: "g", share: 1, queues: [{ id: "k", share: 0 }, { id: "a", share: 1 }], spill: "z" },
        { id: "h", share: 1, queues: [] },
        { id: "a", share: 1 },
      ],
      spill: "none",
    };
    expect(stateProblems(state({ tree }))).toEqual([
      "The queue a is in the list two times.",
      "The spill queue none is not in the list of queues.",
      "The queue a holds jobs, so it has no spill queue.",
      "The queue k needs a share above 0.",
      "The spill queue z is not in the list of queues.",
      "The queue a is in the tree two times.",
      "The queue h has an empty list of queues.",
    ]);
    // A queue that holds jobs can have the spill value null.
    expect(stateProblems(state({ tree: { queues: [{ id: "a", share: 1, spill: null }], spill: null } }))).toEqual([]);
  });

  it("finds the problems of one job", () => {
    const waiting = [
      job(""),
      job("far", { queue: "nowhere" }),
      job("group", { queue: "g" }),
      job("size", { size: -1 }),
      job("law", { size: { family: "recorded", values: [] } }),
      job("needs", { needs: { gpu: 1, cpu: -1, mem: Number.NaN } }),
      job("numbers", { priority: Number.NaN, since: Number.POSITIVE_INFINITY }),
      job("self", { deps: ["self"] }),
      job("lost", { deps: ["nobody"] }),
    ];
    expect(stateProblems(state({ waiting }))).toEqual([
      "A job needs an id.",
      "The job far is in the unknown queue nowhere.",
      "The job group is in the queue g, which holds queues.",
      "The job size has a bad size: -1 is not a finite number of 0 or more.",
      "The job law has a bad size: recorded: the list of the values is empty.",
      "The job needs needs the unknown resource gpu.",
      "The job needs needs an amount of cpu that is not a finite number of 0 or more.",
      "The job needs needs an amount of mem that is not a finite number of 0 or more.",
      "The job numbers has a priority that is not a finite number.",
      "The job numbers has a wait start that is not a finite number.",
      "The job self depends on itself.",
      "The job lost depends on the unknown job nobody.",
    ]);
  });

  it("finds a job that is in the state two times", () => {
    expect(stateProblems(state({ waiting: [job("x"), job("x")] }))).toEqual(["The job x is in the state two times."]);
    expect(stateProblems(state({ waiting: [job("x")], running: [{ job: job("x"), start: T }] }))).toEqual(["The job x is in the state two times."]);
    const done = { id: "x", queue: "a", start: T - 5, end: T, done: true };
    expect(stateProblems(state({ waiting: [job("x")], ended: [done] }))).toEqual(["The job x is in the state two times."]);
    // A job that went back to its queue has an ended record that is not complete: it is in the state one time.
    expect(stateProblems(state({ waiting: [job("x")], ended: [{ ...done, done: false }] }))).toEqual([]);
  });

  it("gives problems, not a TypeError, for a state from JSON that lacks a field", () => {
    const { deps: _deps, ...noDeps } = job("j");
    const { needs: _needs, ...noNeeds } = job("k");
    expect(stateProblems(state({ waiting: [noDeps as Job, noNeeds as Job] }))).toEqual([
      "The job j has dependencies that are not a list.",
      "The job k has needs that are not a record of amounts.",
    ]);
    expect(stateProblems(state({ waiting: [job("n", { affinity: 3 as unknown as string })] }))).toEqual(["The job n has an affinity that is not a text or null."]);
    const nullQueues = { queues: [{ id: "a", share: 1, queues: null as unknown as undefined }], spill: null };
    expect(stateProblems(state({ tree: nullQueues }))).toContain("The queue a has a list of queues that is not a list.");
    const { waiting: _waiting, ...noWaiting } = state();
    expect(stateProblems(noWaiting as SchedulerState)).toEqual(["The state has no list of waiting."]);
    expect(stateProblems({ ...state(), tree: null as unknown as QueueTree })).toEqual(["The state has no tree of queues."]);
    expect(stateProblems(state({ running: [{ start: T } as unknown as SchedulerState["running"][number]] }))).toEqual(["A running record has no job."]);
  });

  it("finds two complete records of one job, and a dependency on a job that stopped and does not wait", () => {
    const done = { id: "x", queue: "a", start: T - 5, end: T, done: true };
    expect(stateProblems(state({ ended: [done, { ...done, start: T, end: T + 5 }] }))).toEqual(["The job x has two complete records."]);
    const stopped = { ...done, done: false };
    expect(stateProblems(state({ waiting: [job("w", { deps: ["x"] })], ended: [stopped] }))).toEqual(["The job w depends on the job x, which stopped and does not wait."]);
    // The stopped job waits again, so the job w can start after it.
    expect(stateProblems(state({ waiting: [job("x"), job("w", { deps: ["x"] })], ended: [stopped] }))).toEqual([]);
  });

  it("finds a cycle of dependencies, and accepts a chain", () => {
    const chain = [job("p", { deps: ["q"] }), job("q", { deps: ["r"] }), job("r")];
    expect(stateProblems(state({ waiting: chain }))).toEqual([]);
    // The job s depends on the cycle, and it is not a part of it.
    const waiting = [job("p", { deps: ["q"] }), job("q", { deps: ["r"] }), job("s", { deps: ["p"] })];
    const problems = stateProblems(state({ waiting, running: [{ job: job("r", { deps: ["p"] }), start: T }] }));
    expect(problems).toHaveLength(1);
    const names = /^The jobs (.+) depend on each other\.$/.exec(problems[0] ?? "")?.[1]?.split(", ") ?? [];
    expect([...names].sort()).toEqual(["p", "q", "r"]);
  });

  it("finds the bad times, the bad seed and the bad count of the ticks", () => {
    const bad = state({
      running: [{ job: job("r"), start: Number.NaN }],
      ended: [
        { id: "back", queue: "a", start: T, end: T - 1, done: true },
        { id: "open", queue: "a", start: T, end: Number.POSITIVE_INFINITY, done: true },
        { id: "fine", queue: "a", start: T, end: T, done: true },
      ],
      seed: Number.NaN,
      ticks: -1,
    });
    expect(stateProblems(bad)).toEqual([
      "The job r has a start that is not a finite number.",
      "The ended record of the job back has a bad time.",
      "The ended record of the job open has a bad time.",
      "The seed is not a finite number.",
      "The count of the ticks is not a whole number of 0 or more.",
    ]);
    expect(stateProblems(state({ ticks: 1.5 }))).toEqual(["The count of the ticks is not a whole number of 0 or more."]);
  });

  it("accepts a need above the capacity of a resource, because the capacity can change", () => {
    expect(stateProblems(state({ waiting: [job("large", { needs: { cpu: 400 } })] }))).toEqual([]);
  });
});
