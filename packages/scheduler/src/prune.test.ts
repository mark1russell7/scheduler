import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { initialArb, intentsArb, scenarioOf } from "../test/support.ts";
import { hybridPolicy, policyTerm } from "./hybrid.ts";
import { emptyState, stateProblems, type EndedJob, type Job, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { policyRegistry, type PolicyRegistry, type PolicySpec } from "./policy.ts";
import { policyHistoryMs, pruneEnded } from "./prune.ts";
import { applyEvent, pickDifference, replay, type FactEvent, type SchedulerEvent } from "./replay.ts";
import { tick, type JobPick } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "a", size: 1, needs: { slot: 1 }, deps: [], priority: 2, affinity: null, since: T, ...extra });
const record = (id: string, end: number, extra: Partial<EndedJob> = {}): EndedJob => ({ id, queue: "a", start: T - 9 * HOUR, end, done: true, ...extra });
const EMPTY: SchedulerState = emptyState({ queues: [{ id: "a", share: 1 }, { id: "b", share: 1 }], spill: null }, [{ id: "slot", capacity: 2 }]);
const ids = (state: SchedulerState): string[] => state.ended.map((each) => each.id);

describe("the prune event", () => {
  const state: SchedulerState = {
    ...EMPTY,
    waiting: [job("w", { deps: ["dep"] }), job("stopped")],
    running: [{ job: job("r", { deps: ["old-dep"] }), start: T - HOUR }],
    ended: [record("old", T - 2 * HOUR), record("dep", T - 2 * HOUR), record("old-dep", T - 2 * HOUR), record("stopped", T - 2 * HOUR, { done: false }), record("later", T - 2 * HOUR), record("edge", T - HOUR), record("new", T - HOUR + 1)],
  };

  it("removes each record up to the time, and keeps the records that a job of the state needs", () => {
    expect(stateProblems(state)).toEqual([]);
    const next = applyEvent(state, { type: "prune", at: T, before: T - HOUR, keep: ["later"] });
    expect(ids(next)).toEqual(["dep", "old-dep", "stopped", "later", "new"]);
    expect({ ...next, ended: state.ended }).toEqual(state);
    expect(stateProblems(next)).toEqual([]);
    expect(ids(applyEvent(state, { type: "prune", at: T, before: T - HOUR }))).toEqual(["dep", "old-dep", "stopped", "new"]);
  });

  it("removes the stopped runs of a complete job that a job depends on", () => {
    const twice = { ...EMPTY, waiting: [job("w", { deps: ["x"] })], ended: [record("x", T - 3 * HOUR, { done: false }), record("x", T - 2 * HOUR)] };
    expect(applyEvent(twice, { type: "prune", at: T, before: T }).ended).toEqual([record("x", T - 2 * HOUR)]);
  });

  it("refuses a time after the event and a list that has no ids", () => {
    const prune = (event: object) => (): SchedulerState => applyEvent(state, { type: "prune", at: T, ...event } as unknown as FactEvent);
    const time = new RangeError("The time `before` of a prune is a finite number, at the time of the event or before it.");
    expect(prune({ before: T })).not.toThrow();
    expect(prune({ before: T + 1 })).toThrow(time);
    expect(prune({ before: Number.NEGATIVE_INFINITY })).toThrow(time);
    expect(prune({})).toThrow(time);
    expect(prune({ before: T, keep: "later" })).toThrow(new RangeError("The jobs that a prune keeps are a list of ids."));
    expect(prune({ before: T, keep: [1] })).toThrow(new RangeError("The jobs that a prune keeps are a list of ids."));
  });
});

const DAY = 24 * HOUR;

/** The kinds that `hybridRegistry` adds to the policies of the package. */
const ADDED = ["windows", "one", "decay", "host"];

/**
 * This function gives the policies of the package, three hybrids and a policy of a host. Each test calls it for itself.
 * A constant here makes the hybrids while the file loads, and then each mutant of the hybrids starts all tests.
 */
function hybridRegistry(): PolicyRegistry {
  const share = policyTerm({ kind: "multiqueue", params: { servedWindowMs: 2 * HOUR } });
  const strideTerm = policyTerm({ kind: "stride", params: { windowMs: 3 * HOUR } });
  return policyRegistry([
    ...POLICIES.values(),
    hybridPolicy("windows", { combinator: "fallback", args: [share, strideTerm] }),
    hybridPolicy("one", share),
    hybridPolicy("decay", { combinator: "sequence", args: [policyTerm({ kind: "fair-share" }), strideTerm] }),
    { kind: "host", params: [], next: (view) => (view.ready[0] === undefined ? null : { job: view.ready[0].id }) },
  ]);
}

describe("the history of a policy", () => {
  it("is the window of the policy, 0 for no window, and infinite for a policy that reads all records", () => {
    const history = Object.fromEntries([...POLICIES.keys()].map((kind) => [kind, policyHistoryMs({ kind })]));
    const none = ["fifo", "strict-priority", "shortest-job", "shortest-remaining", "earliest-deadline", "lottery", "drf", "backfill", "conservative-backfill", "priority-order", "score-order", "due-order", "lease-queue"];
    expect(history).toEqual({ multiqueue: DAY, stride: DAY, "fair-share": Number.POSITIVE_INFINITY, ...Object.fromEntries(none.map((kind) => [kind, 0])) });
    expect(policyHistoryMs({ kind: "multiqueue", params: { servedWindowMs: HOUR } })).toBe(HOUR);
    expect(policyHistoryMs({ kind: "stride", params: { windowMs: HOUR } })).toBe(HOUR);
    expect(() => policyHistoryMs({ kind: "no-such-policy" })).toThrow(RangeError);
  });

  it("is the longest time of the parts for a hybrid, and infinite for a policy of a host that does not tell it", () => {
    const registry = hybridRegistry();
    expect([...registry.keys()]).toEqual([...POLICIES.keys(), ...ADDED]);
    const history = (kind: string): number => policyHistoryMs({ kind }, registry);
    expect(history("windows")).toBe(3 * HOUR);
    expect(history("one")).toBe(2 * HOUR);
    expect(history("decay")).toBe(Number.POSITIVE_INFINITY);
    expect(history("host")).toBe(Number.POSITIVE_INFINITY);
  });
});

/** This function replays events with a prune after each one. It keeps the records that a later job depends on. */
function prunedReplay(initial: SchedulerState, policy: PolicySpec, events: readonly SchedulerEvent[], registry: PolicyRegistry): { readonly picks: JobPick[]; readonly state: SchedulerState; readonly removed: number; readonly events: SchedulerEvent[] } {
  let state = initial;
  let removed = 0;
  const picks: JobPick[] = [];
  const history: SchedulerEvent[] = [];
  events.forEach((event, index) => {
    if (event.type === "tick") {
      const result = tick(state, policy, event.at, registry);
      picks.push(...result.picks);
      state = result.state;
    } else state = applyEvent(state, event);
    const keep = events.slice(index + 1).flatMap((each) => (each.type === "submit" ? each.job.deps : []));
    const pruned = pruneEnded({ state, policy, now: event.at, keep }, registry);
    history.push(event, ...(pruned.event === null ? [] : [pruned.event]));
    state = pruned.state;
    removed += pruned.removed;
  });
  return { picks, state, removed, events: history };
}

describe("the prune of the ended records", () => {
  const window = 30 * MINUTE;
  const policies: readonly PolicySpec[] = [...POLICIES.keys(), ...ADDED].map((kind) =>
    kind === "multiqueue" ? { kind, params: { servedWindowMs: window } } : kind === "stride" ? { kind, params: { windowMs: window } } : kind === "shortest-remaining" ? { kind, params: { unitMs: 10 * MINUTE } } : { kind },
  );

  it.each(policies)("gives the picks of the policy $kind with a prune after each event", async (policy) => {
    const registry = hybridRegistry();
    let removed = 0;
    await fc.assert(
      fc.property(initialArb, intentsArb, (initial, intents) => {
        const { events, picks, state } = scenarioOf(initial, policy, intents, registry);
        const pruned = prunedReplay(initial, policy, events, registry);
        expect(pickDifference(picks, pruned.picks)).toBeNull();
        expect({ ...pruned.state, ended: [] }).toEqual({ ...state, ended: [] });
        expect(stateProblems(pruned.state)).toEqual([]);
        // The prune is an event of the history, so a replay of the history gives the same state.
        expect(replay(initial, policy, pruned.events, registry)).toEqual({ picks: pruned.picks, state: pruned.state });
        removed += pruned.removed;
      }),
      { numRuns: 60, seed: 11 },
    );
    // A policy that reads all records keeps them. Each other policy loses records in these scenarios.
    if (policyHistoryMs(policy, registry) === Number.POSITIVE_INFINITY) expect(removed).toBe(0);
    else expect(removed).toBeGreaterThan(0);
  });

  it("keeps the records in the window of the service, because a prune inside the window changes the next pick", () => {
    const policy: PolicySpec = { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: HOUR } };
    const state: SchedulerState = { ...EMPTY, waiting: [job("a2"), job("b1", { queue: "b" })], ended: [record("a0", T - HOUR), record("a1", T - 1)] };
    const first = (each: SchedulerState): string | undefined => tick(each, policy, T).picks[0]?.job;
    const pruned = pruneEnded({ state, policy, now: T });
    expect(pruned).toEqual({ event: { type: "prune", at: T, before: T - HOUR }, removed: 1, state: { ...state, ended: [record("a1", T - 1)] } });
    expect([first(state), first(pruned.state)]).toEqual(["b1", "b1"]);
    expect(first(applyEvent(state, { type: "prune", at: T, before: T }))).toBe("a2");
  });

  it("gives no event and the same state when no record goes", () => {
    const state: SchedulerState = { ...EMPTY, ended: [record("a0", T - HOUR)] };
    for (const policy of [{ kind: "multiqueue" }, { kind: "fair-share" }]) {
      const pruned = pruneEnded({ state, policy, now: T });
      expect(pruned).toEqual({ event: null, removed: 0, state });
      expect(pruned.state).toBe(state);
    }
    expect(pruneEnded({ state, policy: { kind: "fifo" }, now: T, keep: ["a0"] }).event).toBeNull();
    expect(pruneEnded({ state: { ...state, ended: [...state.ended, record("a1", T)] }, policy: { kind: "fifo" }, now: T, keep: ["a0"] }).event).toEqual({ type: "prune", at: T, before: T, keep: ["a0"] });
    expect(pruneEnded({ state, policy: { kind: "fifo" }, now: T, keep: [] }).event).toEqual({ type: "prune", at: T, before: T });
    expect(() => pruneEnded({ state, policy: { kind: "fifo" }, now: Number.NaN })).toThrow(RangeError);
  });

  it("keeps the size of a state for a service that runs for a long time", () => {
    const policy: PolicySpec = { kind: "multiqueue", params: { servedWindowMs: HOUR } };
    let state = EMPTY;
    let most = 0;
    // One job each minute for one day. The window of one hour holds 60 of the 1440 records.
    for (let minute = 0; minute < 1440; minute += 1) {
      const at = T + minute * MINUTE;
      state = applyEvent(state, { type: "submit", at, job: job(`j${minute}`, { since: at }) });
      state = tick(state, policy, at).state;
      state = applyEvent(state, { type: "end", at, job: `j${minute}` });
      state = pruneEnded({ state, policy, now: at }).state;
      most = Math.max(most, state.ended.length);
    }
    expect(most).toBe(60);
  });
});
