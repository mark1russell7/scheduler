/**
 * The shared parts of the tests: the state of the engine for an input of the flat policy, scenarios of events from
 * intents, and their arbitraries. The data are synthetic.
 */
import * as fc from "fast-check";
import {
  POLICIES,
  applyEvent,
  emptyState,
  queuePaths,
  tick,
  type Job,
  type JobPick,
  type PolicyRegistry,
  type PolicySpec,
  type Queue,
  type QueueTree,
  type SchedulerEvent,
  type SchedulerState,
} from "../src/index.ts";
import type { MultiqueueInput, MultiqueuePick } from "../src/multiqueue/index.ts";

/** The one resource of the state of a flat input: each job holds one slot. */
export const SLOT = "slot";

/** This function gives the whole count of a queue in a record of counts. */
function countOf(record: Readonly<Record<string, number>> | undefined, id: string): number {
  return record !== undefined && Object.hasOwn(record, id) ? Math.max(0, record[id] ?? 0) : 0;
}

/**
 * This function gives the state and the policy of the engine for an input of the flat policy with whole counts.
 * Each claim is a running job, each served pick is an ended run in the window, and the free slots are the limit.
 */
export function coreOf(input: MultiqueueInput, limit: number = Number.POSITIVE_INFINITY): { readonly state: SchedulerState; readonly policy: PolicySpec } {
  const ids = [...new Set(input.queues.map((queue) => queue.id))];
  const filler = (id: string, queue: string): Job => ({ id, queue, size: 1, needs: { [SLOT]: 1 }, deps: [], priority: 0, affinity: null, since: input.now });
  const running = ids.flatMap((id) => Array.from({ length: countOf(input.claims, id) }, (_, k) => ({ job: filler(`claim/${id}/${k}`, id), start: input.now })));
  const ended = ids.flatMap((id) =>
    Array.from({ length: countOf(input.served, id) }, (_, k) => ({ id: `served/${id}/${k}`, queue: id, start: input.now - 1, end: input.now, done: true })),
  );
  const waiting = input.candidates.map((candidate): Job => ({
    id: candidate.ref,
    queue: candidate.queue,
    size: 1,
    needs: { [SLOT]: 1 },
    deps: [],
    priority: candidate.priority,
    affinity: candidate.repo,
    since: candidate.since,
  }));
  // The params of the policy hold one urgent tier, with the wait 0, and one other tier of the overdue rule.
  const tiers = input.overdue === undefined ? [] : "afterMs" in input.overdue ? [input.overdue] : input.overdue;
  const urgent = tiers.filter((tier) => tier.afterMs === 0);
  const late = tiers.filter((tier) => tier.afterMs !== 0);
  if (urgent.length > 1 || late.length > 1) throw new Error("The multiqueue policy of the engine holds one urgent tier and one other tier of the overdue rule.");
  const overdue = {
    ...(late[0] === undefined ? {} : { overdue: true, overdueAfterMs: late[0].afterMs, overdueMaxPriority: late[0].maxPriority }),
    ...(urgent[0] === undefined ? {} : { urgent: true, urgentMaxPriority: urgent[0].maxPriority }),
  };
  return {
    state: {
      resources: [{ id: SLOT, capacity: running.length + Math.min(limit, waiting.length) }],
      tree: { queues: input.queues, spill: input.spill },
      waiting,
      running,
      ended,
      warm: input.warm,
      seed: 0,
      ticks: 0,
    },
    // A window of 1 ms holds each ended run of the state, because each run ends at the time of the tick.
    policy: { kind: "multiqueue", params: { agingMs: input.agingMs, servedWindowMs: 1, ...overdue } },
  };
}

/** This function gives the picks of one tick of the engine for an input of the flat policy, in the form of the flat policy. */
export function tickOrder(input: MultiqueueInput, limit: number = Number.POSITIVE_INFINITY): MultiqueuePick[] {
  const { state, policy } = coreOf(input, limit);
  const candidates = new Map(input.candidates.map((candidate) => [candidate.ref, candidate]));
  return tick(state, policy, input.now).picks.map((pick) => {
    const candidate = candidates.get(pick.job);
    const level = pick.levels[0];
    if (candidate === undefined || level === undefined || pick.levels.length !== 1) throw new Error(`The pick of ${pick.job} has no candidate or not one level.`);
    return { candidate, target: level.target, load: level.load, aging: level.aging, tier: level.tier ?? "share" };
  });
}

/** This function freezes a value and each value in it. A function that changes a frozen input throws. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const item of Object.values(value)) deepFreeze(item);
  return value;
}

/** One intent of a scenario. The scenario makes a good event from it for its state, or no event. */
export type Intent =
  | {
      readonly kind: "submit";
      readonly queue: number;
      readonly needs: readonly number[];
      readonly deps: readonly number[];
      readonly priority: number;
      readonly affinity: number | null;
      readonly age: number;
    }
  | { readonly kind: "end" | "requeue" | "cancel"; readonly index: number }
  | { readonly kind: "capacity"; readonly resource: number; readonly capacity: number }
  | { readonly kind: "warm"; readonly keys: readonly number[] }
  | { readonly kind: "tick"; readonly wait: number };

/** One step of a scenario: the event, the picks of the event and the state after it. */
export interface Step {
  readonly event: SchedulerEvent;
  readonly picks: readonly JobPick[];
  readonly before: SchedulerState;
  readonly state: SchedulerState;
}

/** A scenario: the events that the intents gave, with the picks and the state of each step. */
export interface Scenario {
  readonly initial: SchedulerState;
  readonly events: readonly SchedulerEvent[];
  readonly steps: readonly Step[];
  readonly picks: readonly JobPick[];
  readonly state: SchedulerState;
}

/** The affinity keys of the scenarios. */
export const KEYS: readonly string[] = ["key/one", "key/two", "key/three"];

// A fixed time, so that no scenario reads the clock.
const START = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;

/** This function gives the event of an intent for a state, or `null` when the state has no good event for it. */
function eventOf(state: SchedulerState, intent: Intent, at: number, count: number): SchedulerEvent | null {
  switch (intent.kind) {
    case "submit": {
      const leaves = [...queuePaths(state.tree).keys()];
      const queue = leaves[intent.queue % Math.max(1, leaves.length)];
      if (queue === undefined) return null;
      const live = [...state.waiting, ...state.running.map((run) => run.job)].map((job) => job.id);
      // A job that stopped and left the state with a cancel does not end, so no new job depends on it.
      const known = [...live, ...state.ended.filter((record) => record.done || live.includes(record.id)).map((record) => record.id)];
      const deps = [...new Set(intent.deps.flatMap((dep) => (known.length === 0 ? [] : [known[dep % known.length] ?? ""])))];
      const needs = Object.fromEntries(state.resources.flatMap((resource, i) => ((intent.needs[i] ?? 0) > 0 ? [[resource.id, intent.needs[i] ?? 0]] : [])));
      const affinity = intent.affinity === null ? null : (KEYS[intent.affinity % KEYS.length] ?? null);
      return { type: "submit", at, job: { id: `job/${count}`, queue, size: 1 + (count % 5), needs, deps, priority: intent.priority, affinity, since: at - intent.age * MINUTE } };
    }
    case "end":
    case "requeue": {
      const run = state.running[intent.index % Math.max(1, state.running.length)];
      return run === undefined ? null : { type: intent.kind, at, job: run.job.id };
    }
    case "cancel": {
      const free = state.waiting.filter((job) => state.waiting.every((other) => !other.deps.includes(job.id)));
      const job = free[intent.index % Math.max(1, free.length)];
      return job === undefined ? null : { type: "cancel", at, job: job.id };
    }
    case "capacity": {
      const resource = state.resources[intent.resource % Math.max(1, state.resources.length)];
      return resource === undefined ? null : { type: "capacity", at, resource: resource.id, capacity: intent.capacity };
    }
    case "warm":
      return { type: "warm", at, keys: [...new Set(intent.keys.map((key) => KEYS[key % KEYS.length] ?? ""))] };
    case "tick":
      return { type: "tick", at };
  }
}

/**
 * This function makes a scenario from intents. Each intent gives one good event for the state at its time, or no event.
 * The time goes forward by one minute for each fact, and by the wait of each tick.
 */
export function scenarioOf(initial: SchedulerState, policy: PolicySpec, intents: readonly Intent[], registry: PolicyRegistry = POLICIES): Scenario {
  let state = initial;
  let at = START;
  let count = 0;
  const steps: Step[] = [];
  for (const intent of intents) {
    at += intent.kind === "tick" ? intent.wait * MINUTE : MINUTE;
    const event = eventOf(state, intent, at, count);
    if (event === null) continue;
    if (event.type === "submit") count += 1;
    const before = state;
    const result = event.type === "tick" ? tick(state, policy, event.at, registry) : { picks: [], state: applyEvent(state, event) };
    state = result.state;
    steps.push({ event, picks: result.picks, before, state });
  }
  return { initial, events: steps.map((step) => step.event), steps, picks: steps.flatMap((step) => step.picks), state };
}

/** The arbitrary of a share. */
const shareArb: fc.Arbitrary<number> = fc.constantFrom(1, 1, 2, 3, 0.5);

/**
 * The arbitrary of a tree of queues: from 1 to 4 top queues, and each top queue holds jobs or from 1 to 3 child queues.
 * A spill queue is a queue of its level, or `null`.
 */
export const treeArb: fc.Arbitrary<QueueTree> = fc
  .record({
    tops: fc.array(fc.record({ share: shareArb, children: fc.array(shareArb, { maxLength: 3 }), spill: fc.option(fc.nat({ max: 2 }), { nil: null }) }), {
      minLength: 1,
      maxLength: 4,
    }),
    spill: fc.option(fc.nat({ max: 3 }), { nil: null }),
  })
  .map(({ tops, spill }) => {
    const queues = tops.map((top, i): Queue => {
      const id = `q${i}`;
      if (top.children.length === 0) return { id, share: top.share };
      return {
        id,
        share: top.share,
        queues: top.children.map((share, k) => ({ id: `${id}.${k}`, share })),
        spill: top.spill === null ? null : `${id}.${top.spill % top.children.length}`,
      };
    });
    return { queues, spill: spill === null ? null : `q${spill % tops.length}` };
  });

/** The arbitrary of a first state: a tree, from 1 to 3 resources with whole capacities, and a seed. */
export const initialArb: fc.Arbitrary<SchedulerState> = fc
  .record({ tree: treeArb, capacities: fc.array(fc.constantFrom(0, 1, 2, 3, 4, 6, 8), { minLength: 1, maxLength: 3 }), seed: fc.nat() })
  .map(({ tree, capacities, seed }) =>
    emptyState(
      tree,
      capacities.map((capacity, i) => ({ id: `r${i}`, capacity })),
      seed,
    ),
  );

/** The arbitrary of one intent. A submit and a tick come more frequently than the other intents. */
export const intentArb: fc.Arbitrary<Intent> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant("submit" as const),
      queue: fc.nat({ max: 11 }),
      needs: fc.array(fc.constantFrom(0, 0, 1, 1, 1, 2, 3), { maxLength: 3 }),
      deps: fc.oneof({ weight: 3, arbitrary: fc.constant<number[]>([]) }, { weight: 1, arbitrary: fc.array(fc.nat({ max: 40 }), { minLength: 1, maxLength: 2 }) }),
      priority: fc.integer({ min: 0, max: 3 }),
      affinity: fc.option(fc.nat({ max: 2 }), { nil: null }),
      age: fc.integer({ min: 0, max: 3000 }),
    }),
  },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("tick" as const), wait: fc.integer({ min: 0, max: 600 }) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("end" as const), index: fc.nat({ max: 20 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("requeue" as const), index: fc.nat({ max: 20 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("cancel" as const), index: fc.nat({ max: 20 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("capacity" as const), resource: fc.nat({ max: 2 }), capacity: fc.integer({ min: 0, max: 6 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("warm" as const), keys: fc.array(fc.nat({ max: 2 }), { maxLength: 3 }) }) },
);

/** The arbitrary of the intents of one scenario. The size "max" gives long lists as frequently as short lists. */
export const intentsArb: fc.Arbitrary<Intent[]> = fc.array(intentArb, { maxLength: 40, size: "max" });
