import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { deepFreeze, initialArb, intentsArb, scenarioOf } from "../test/support.ts";
import { emptyState, stateProblems, type Job, type SchedulerState } from "./model.ts";
import type { PolicySpec } from "./policy.ts";
import { applyEvent, pickDifference, replay, type FactEvent, type SchedulerEvent } from "./replay.ts";
import type { JobPick } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "a", size: 1, needs: { slot: 1 }, deps: [], priority: 2, affinity: null, since: T, ...extra });

/** A state with two queues of equal shares and two slots. */
const INITIAL: SchedulerState = emptyState({ queues: [{ id: "a", share: 1 }, { id: "b", share: 1 }], spill: null }, [{ id: "slot", capacity: 2 }]);
const POLICY: PolicySpec = { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: HOUR } };

/** A recorded list of events. */
const EVENTS: readonly SchedulerEvent[] = [
  { type: "submit", at: T, job: job("a1") },
  { type: "submit", at: T, job: job("a2") },
  { type: "submit", at: T, job: job("b1", { queue: "b" }) },
  { type: "submit", at: T, job: job("b2", { queue: "b", deps: ["a1"] }) },
  { type: "tick", at: T + MINUTE },
  { type: "end", at: T + 2 * MINUTE, job: "a1" },
  { type: "tick", at: T + 3 * MINUTE },
  { type: "requeue", at: T + 4 * MINUTE, job: "b1" },
  { type: "tick", at: T + 5 * MINUTE },
  { type: "capacity", at: T + 6 * MINUTE, resource: "slot", capacity: 3 },
  { type: "tick", at: T + 7 * MINUTE },
];

describe("the replay refuses an event that is not good, with its index", () => {
  it("refuses a time below the time of the event before it", () => {
    const events: SchedulerEvent[] = [{ type: "submit", at: T, job: job("a1") }, { type: "tick", at: T + 2 * MINUTE }, { type: "end", at: T + 3 * MINUTE, job: "a1" }, { type: "tick", at: T + MINUTE }];
    expect(() => replay(INITIAL, POLICY, events)).toThrow(new RangeError(`The event 3 is not good. The time ${T + MINUTE} is before the time ${T + 3 * MINUTE} of the event before it.`));
  });

  it("refuses an event from JSON that lacks a field, with a RangeError and not a TypeError", () => {
    expect(() => replay(INITIAL, POLICY, [{ type: "warm", at: T } as unknown as SchedulerEvent])).toThrow(new RangeError("The event 0 is not good. The keys of a warm event are a list of texts."));
    expect(() => replay(INITIAL, POLICY, [{ type: "end", at: T } as unknown as SchedulerEvent])).toThrow(new RangeError("The event 0 is not good. An end or a requeue event names its job with a text."));
    expect(() => replay(INITIAL, POLICY, [{ type: "submit", at: T } as unknown as SchedulerEvent])).toThrow(new RangeError("The event 0 is not good. A submit event needs a job."));
    const { deps: _deps, ...noDeps } = job("a1");
    expect(() => replay(INITIAL, POLICY, [{ type: "submit", at: T, job: noDeps as Job }])).toThrow(/^The event 0 is not good. The job a1 has dependencies that are not a list.$/);
  });
});

const pick = (tick: number, minute: number, id: string, queue: string, target: number, load: number): JobPick => ({ tick, at: T + minute * MINUTE, job: id, queue, levels: [{ queue, target, load, aging: 0 }] });

/** The pick history of the recorded events. A replay gives exactly these picks. */
const HISTORY: readonly JobPick[] = [
  pick(0, 1, "a1", "a", 0.5, 0),
  pick(0, 1, "b1", "b", 1, 0),
  // The run of a1 is in the window of the service, so the two queues have the same load. The tie goes to the first queue.
  pick(1, 3, "a2", "a", 1.5, 1),
  // The job b2 waits from the end of its dependency, so it goes before the job b1, which waits from its return.
  pick(2, 5, "b2", "b", 2, 1),
  pick(3, 7, "b1", "b", 3, 2),
];

describe("the events", () => {
  it("adds a job that waits", () => {
    const state = applyEvent(INITIAL, { type: "submit", at: T, job: job("a1") });
    expect(state).toEqual({ ...INITIAL, waiting: [job("a1")] });
    expect(INITIAL.waiting).toEqual([]);
  });

  it("refuses a job that is not good for the state", () => {
    const state = replay(INITIAL, POLICY, EVENTS.slice(0, 6)).state;
    const submit = (item: Job) => (): SchedulerState => applyEvent(state, { type: "submit", at: T, job: item });
    // The state has the job a1 as an ended run, the job b1 as a running job and the job a2 as a job that waits.
    expect(submit(job("a1"))).toThrow(new RangeError("The state has the job a1 already."));
    expect(submit(job("b1"))).toThrow(new RangeError("The state has the job b1 already."));
    expect(submit(job("a2"))).toThrow(new RangeError("The state has the job a2 already."));
    expect(submit(job(""))).toThrow(new RangeError("A job needs an id."));
    expect(submit(job("new", { queue: "z", needs: { gpu: 1 }, deps: ["nobody", "new"] }))).toThrow(
      new RangeError("The job new is in the unknown queue z. The job new needs the unknown resource gpu. The job new depends on the unknown job nobody. The job new depends on itself."),
    );
    // A dependency can be a job that waits, that runs or that ended.
    expect(submit(job("new", { deps: ["a1", "b1", "a2"] }))).not.toThrow();
  });

  it("ends a running job, and puts a stopped job at the end of the jobs that wait", () => {
    const started = replay(INITIAL, POLICY, EVENTS.slice(0, 5)).state;
    expect(started.running.map((run) => run.job.id)).toEqual(["a1", "b1"]);
    const ended = applyEvent(started, { type: "end", at: T + 2 * MINUTE, job: "a1" });
    expect(ended.running.map((run) => run.job.id)).toEqual(["b1"]);
    expect(ended.ended).toEqual([{ id: "a1", queue: "a", start: T + MINUTE, end: T + 2 * MINUTE, done: true }]);
    expect(ended.waiting).toBe(started.waiting);
    const back = applyEvent(started, { type: "requeue", at: T + 4 * MINUTE, job: "b1" });
    expect(back.running.map((run) => run.job.id)).toEqual(["a1"]);
    expect(back.ended).toEqual([{ id: "b1", queue: "b", start: T + MINUTE, end: T + 4 * MINUTE, done: false }]);
    expect(back.waiting).toEqual([...started.waiting, job("b1", { queue: "b", since: T + 4 * MINUTE })]);
    expect(stateProblems(back)).toEqual([]);
    // A run can end at the time of its start.
    expect(applyEvent(started, { type: "end", at: T + MINUTE, job: "a1" }).ended[0]?.end).toBe(T + MINUTE);
  });

  it("refuses the end of a job that does not run, and an end before the start", () => {
    const started = replay(INITIAL, POLICY, EVENTS.slice(0, 5)).state;
    expect(() => applyEvent(started, { type: "end", at: T + HOUR, job: "a2" })).toThrow(new RangeError("The job a2 does not run."));
    expect(() => applyEvent(started, { type: "requeue", at: T + HOUR, job: "nobody" })).toThrow(new RangeError("The job nobody does not run."));
    expect(() => applyEvent(started, { type: "end", at: T, job: "a1" })).toThrow(new RangeError("The job a1 ends before its start."));
    expect(() => applyEvent(started, { type: "requeue", at: T, job: "b1" })).toThrow(new RangeError("The job b1 ends before its start."));
  });

  it("removes a waiting job with a cancel, and keeps no record of it", () => {
    const state = replay(INITIAL, POLICY, EVENTS.slice(0, 5)).state;
    expect(state.waiting.map((item) => item.id)).toEqual(["a2", "b2"]);
    const next = applyEvent(state, { type: "cancel", at: T + 2 * MINUTE, job: "a2" });
    expect(next).toEqual({ ...state, waiting: [job("b2", { queue: "b", deps: ["a1"] })] });
    // The id is free again, because the job had no run.
    expect(applyEvent(next, { type: "submit", at: T + 2 * MINUTE, job: job("a2") }).waiting.map((item) => item.id)).toEqual(["b2", "a2"]);
  });

  it("refuses a cancel of a job that does not wait, and names each job that needs the job", () => {
    const cancel = (state: SchedulerState, id: string) => (): SchedulerState => applyEvent(state, { type: "cancel", at: T + HOUR, job: id });
    const state = replay(INITIAL, POLICY, EVENTS.slice(0, 7)).state;
    expect(cancel(state, "b1")).toThrow(new RangeError("The job b1 does not wait."));
    expect(cancel(state, "a1")).toThrow(new RangeError("The job a1 does not wait."));
    expect(cancel(state, "nobody")).toThrow(new RangeError("The job nobody does not wait."));
    expect(cancel(state, undefined as unknown as string)).toThrow(new RangeError("A cancel event names its job with a text."));
    const waiting = [job("a1"), job("a2", { deps: ["a1"] }), job("a3", { deps: ["a2", "a1"] }), job("a4", { parent: "a3" })];
    const chain = { ...INITIAL, waiting };
    expect(stateProblems(chain)).toEqual([]);
    expect(cancel(chain, "a1")).toThrow(new RangeError("The jobs a2, a3 depend on the job a1. They are cancelled first."));
    expect(cancel(chain, "a3")).toThrow(new RangeError("The job a3 has the nested jobs a4. They are cancelled first."));
    // The jobs go in the order that the messages give.
    const events = ["a4", "a3", "a2", "a1"].map((id): FactEvent => ({ type: "cancel", at: T, job: id }));
    expect(events.reduce(applyEvent, chain)).toEqual(INITIAL);
  });

  it("starts the other waiting jobs of a group after a cancel of one of them", () => {
    const waiting = [job("g1", { group: "g" }), job("g2", { group: "g" }), job("g3", { group: "g" })];
    const state = applyEvent({ ...INITIAL, waiting }, { type: "cancel", at: T, job: "g3" });
    // The group of three jobs does not fit in the two slots. The group of two jobs does.
    expect(replay({ ...INITIAL, waiting }, POLICY, [{ type: "tick", at: T }]).picks).toEqual([]);
    expect(replay(state, POLICY, [{ type: "tick", at: T }]).picks.map((item) => item.job)).toEqual(["g1", "g2"]);
  });

  it("refuses a new job that depends on a job that stopped and was cancelled", () => {
    const back = applyEvent(replay(INITIAL, POLICY, EVENTS.slice(0, 5)).state, { type: "requeue", at: T + 2 * MINUTE, job: "b1" });
    const state = applyEvent(back, { type: "cancel", at: T + 3 * MINUTE, job: "b1" });
    expect(state.ended).toEqual([{ id: "b1", queue: "b", start: T + MINUTE, end: T + 2 * MINUTE, done: false }]);
    expect(stateProblems(state)).toEqual([]);
    const submit = { type: "submit", at: T + 4 * MINUTE, job: job("new", { deps: ["b1", "a1"] }) } as const;
    expect(() => applyEvent(state, submit)).toThrow(new RangeError("The job new depends on the job b1, which stopped and does not wait."));
    expect(() => applyEvent(back, submit)).not.toThrow();
  });

  it("sets the capacity of a resource, and adds a resource with a new id", () => {
    expect(applyEvent(INITIAL, { type: "capacity", at: T, resource: "slot", capacity: 0 }).resources).toEqual([{ id: "slot", capacity: 0 }]);
    expect(applyEvent(INITIAL, { type: "capacity", at: T, resource: "disk", capacity: 5 }).resources).toEqual([{ id: "slot", capacity: 2 }, { id: "disk", capacity: 5 }]);
    expect(() => applyEvent(INITIAL, { type: "capacity", at: T, resource: " ", capacity: 5 })).toThrow(new RangeError("A resource needs an id."));
    expect(() => applyEvent(INITIAL, { type: "capacity", at: T, resource: "slot", capacity: -1 })).toThrow(new RangeError("The resource slot needs a capacity of 0 or more."));
    expect(() => applyEvent(INITIAL, { type: "capacity", at: T, resource: "slot", capacity: Number.NaN })).toThrow(RangeError);
  });

  it("sets the warm keys from a copy of the list", () => {
    const keys = ["key/one", "key/two"];
    const state = applyEvent(INITIAL, { type: "warm", at: T, keys });
    expect(state.warm).toEqual(keys);
    expect(state.warm).not.toBe(keys);
  });

  it("refuses an event with a time that is not finite, and an event of an unknown type", () => {
    expect(() => applyEvent(INITIAL, { type: "warm", at: Number.NaN, keys: [] })).toThrow(new RangeError("The time of an event is a finite number."));
    const unknown = JSON.parse(`{"type":"pause","at":0}`) as FactEvent;
    expect(() => applyEvent(INITIAL, unknown)).toThrow(new RangeError("The event type pause is not known."));
  });
});

describe("the replay", () => {
  it("gives the recorded pick history of the recorded events", () => {
    const result = replay(INITIAL, POLICY, EVENTS);
    expect(result.picks).toEqual(HISTORY);
    expect(pickDifference(HISTORY, result.picks)).toBeNull();
    expect(result.state.ticks).toBe(4);
    expect(result.state.waiting).toEqual([]);
    expect(result.state.running.map((run) => run.job.id)).toEqual(["a2", "b2", "b1"]);
    expect(stateProblems(result.state)).toEqual([]);
  });

  it("gives the same history from the stored text of the state, the policy and the events", () => {
    const stored = JSON.stringify({ initial: INITIAL, policy: POLICY, events: EVENTS, picks: HISTORY });
    const read = deepFreeze(JSON.parse(stored) as { initial: SchedulerState; policy: PolicySpec; events: SchedulerEvent[]; picks: JobPick[] });
    const result = replay(read.initial, read.policy, read.events);
    expect(pickDifference(read.picks, result.picks)).toBeNull();
    expect(result).toEqual(replay(INITIAL, POLICY, EVENTS));
  });

  it("gives no pick for no event, and the first state", () => {
    expect(replay(INITIAL, POLICY, [])).toEqual({ picks: [], state: INITIAL });
  });

  it("tells the index of an event that is not good, and refuses a policy that is not good", () => {
    const events: SchedulerEvent[] = [...EVENTS.slice(0, 5), { type: "end", at: T + 2 * MINUTE, job: "a2" }];
    expect(() => replay(INITIAL, POLICY, events)).toThrow(new RangeError("The event 5 is not good. The job a2 does not run."));
    expect(() => replay(INITIAL, POLICY, [{ type: "tick", at: Number.NaN }])).toThrow(new RangeError("The event 0 is not good. The time of a tick is a finite number."));
    expect(() => replay(INITIAL, { kind: "other" }, [])).toThrow(new RangeError("The policy kind other is not in the registry."));
    try {
      replay(INITIAL, POLICY, events);
      expect.unreachable();
    } catch (error) {
      expect((error as Error).cause).toEqual(new RangeError("The job a2 does not run."));
    }
  });

  it("finds the first place where two pick histories differ", () => {
    expect(pickDifference([], [])).toBeNull();
    expect(pickDifference(HISTORY, [...HISTORY])).toBeNull();
    // The order of the keys of a pick is not a difference.
    const turned = HISTORY.map((item) => ({ levels: item.levels, queue: item.queue, job: item.job, at: item.at, tick: item.tick }));
    expect(pickDifference(HISTORY, turned)).toBeNull();
    const other = HISTORY.map((item, i) => (i === 2 ? { ...item, job: "a9" } : item));
    expect(pickDifference(HISTORY, other)).toEqual({ index: 2, expected: HISTORY[2], actual: other[2] });
    const load = HISTORY.map((item, i) => (i === 3 ? { ...item, levels: item.levels.map((level) => ({ ...level, load: level.load + 1 })) } : item));
    expect(pickDifference(HISTORY, load)?.index).toBe(3);
    expect(pickDifference(HISTORY, HISTORY.slice(0, 4))).toEqual({ index: 4, expected: HISTORY[4], actual: null });
    expect(pickDifference(HISTORY.slice(0, 1), HISTORY)).toEqual({ index: 1, expected: null, actual: HISTORY[1] });
  });
});

describe("the laws of the replay", () => {
  const policies: readonly PolicySpec[] = [
    { kind: "multiqueue" },
    { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: 30 * MINUTE } },
    { kind: "multiqueue", params: { agingMs: 2 * HOUR, overdue: true, overdueAfterMs: 20 * HOUR, overdueMaxPriority: 1 } },
  ];
  const policyArb = fc.constantFrom(...policies);

  it("keeps a good state good after each event", async () => {
    await fc.assert(
      fc.property(initialArb, policyArb, intentsArb, (initial, policy, intents) => {
        expect(stateProblems(initial)).toEqual([]);
        for (const step of scenarioOf(initial, policy, intents).steps) expect(stateProblems(step.state)).toEqual([]);
      }),
      { numRuns: 150 },
    );
  });

  it("gives a recorded pick history again, pick for pick, from the stored text of its inputs", async () => {
    await fc.assert(
      fc.property(initialArb, policyArb, intentsArb, (initial, policy, intents) => {
        // The scenario is the record: it made each tick and each fact one at a time.
        const recorded = scenarioOf(initial, policy, intents);
        const stored = JSON.stringify({ initial, policy, events: recorded.events });
        const read = deepFreeze(JSON.parse(stored) as { initial: SchedulerState; policy: PolicySpec; events: SchedulerEvent[] });
        const result = replay(read.initial, read.policy, read.events);
        expect(pickDifference(recorded.picks, result.picks)).toBeNull();
        expect(result.picks).toEqual(recorded.picks);
        expect(result.state).toEqual(recorded.state);
      }),
      { numRuns: 150 },
    );
  });

  it("gives the same result for two lists in sequence as for the two lists as one list", async () => {
    await fc.assert(
      fc.property(initialArb, policyArb, intentsArb, fc.nat({ max: 40 }), (initial, policy, intents, cut) => {
        const { events } = scenarioOf(initial, policy, intents);
        const whole = replay(initial, policy, events);
        const first = replay(initial, policy, events.slice(0, cut));
        const second = replay(first.state, policy, events.slice(cut));
        expect([...first.picks, ...second.picks]).toEqual(whole.picks);
        expect(second.state).toEqual(whole.state);
      }),
      { numRuns: 100 },
    );
  });

  it("gives one pick for each run: a job starts again only after a return to its queue", async () => {
    await fc.assert(
      fc.property(initialArb, policyArb, intentsArb, (initial, policy, intents) => {
        const { picks, state } = scenarioOf(initial, policy, intents);
        const starts = new Map<string, number>();
        for (const item of picks) starts.set(item.job, (starts.get(item.job) ?? 0) + 1);
        for (const [id, count] of starts) {
          const ended = state.ended.filter((record) => record.id === id);
          const runs = state.running.filter((run) => run.job.id === id).length;
          expect(runs).toBeLessThanOrEqual(1);
          // Each run that ended, and the run that is open, has one pick.
          expect(count).toBe(ended.length + runs);
          // A job is complete one time at most, and its last run is the complete one.
          expect(ended.filter((record) => record.done).length).toBeLessThanOrEqual(1);
          if (runs === 1) expect(ended.every((record) => !record.done)).toBe(true);
        }
        expect(picks).toHaveLength(state.ended.length + state.running.length);
      }),
      { numRuns: 100 },
    );
  });
});
