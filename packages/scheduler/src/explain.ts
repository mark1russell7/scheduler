/**
 * The explain query. It gives the reason that each waiting job does not start, and the graph of the waits with its cycles.
 * It also gives the jobs that no order of ends lets start.
 */
import { stronglyConnectedComponents } from "@mark1russell7/collections/graph";
import { takeLoansBack } from "./loan.ts";
import type { SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { resolvePolicy, type PolicyRegistry, type PolicySpec, type ResolvedPolicy } from "./policy.ts";
import { applyEvent } from "./replay.ts";
import { borrowersOf, capacityOf, roomOf, safeOrder } from "./room.ts";
import { openJobs, startGate, tickWith } from "./tick.ts";

/**
 * One reason that a waiting job does not start.
 *
 * - `dependency`: the job `job` is not complete.
 * - `parent`: the parent `job` does not run.
 * - `capacity`: the claim of the tree of the job is above the capacity of a resource. The job does not start at any time at this capacity.
 * - `room`: the draw of the job is above the free amount of a resource.
 * - `safe-order`: the draw fits, but no safe order of the running trees remains after the start.
 * - `reservation`: the reservation of the job `job` holds the room.
 * - `loan`: the parent `job` runs on a loan. A nested job does not start before the loan of its parent ends. The graph has no edge for this wait, because the loan has a time limit.
 * - `group`: the job is in the group `group`, and the jobs `jobs` of the group cannot start. A job of a group starts only
 *   with each waiting job of the group. Only a job with no reason of its own of the kinds `dependency`, `parent` and
 *   `reservation` gets this reason.
 * - `policy`: the job can start, but the policy does not start it in this tick.
 */
export type WaitReason =
  | { readonly kind: "dependency"; readonly job: string }
  | { readonly kind: "parent"; readonly job: string }
  | { readonly kind: "capacity"; readonly resource: string; readonly claim: number; readonly capacity: number }
  | { readonly kind: "room"; readonly resource: string; readonly amount: number; readonly free: number }
  | { readonly kind: "safe-order" }
  | { readonly kind: "reservation"; readonly job: string }
  | { readonly kind: "loan"; readonly job: string }
  | { readonly kind: "group"; readonly group: string; readonly jobs: readonly string[] }
  | { readonly kind: "policy" };

/** The reasons of one waiting job. An empty list tells that the job can start at this time. */
export interface JobWait {
  readonly job: string;
  readonly reasons: readonly WaitReason[];
}

/**
 * The kind of one edge of the graph of the waits.
 *
 * - `dependency`: a job waits for the end of a dependency.
 * - `parent`: a nested job waits for the start of its parent.
 * - `nested`: a running job waits for the end of a nested job.
 * - `room`: a job waits for the room that the tree of another top job holds.
 * - `reservation`: a job waits for the start of the job with the reservation.
 * - `group`: a job of a group waits for another job of the group that cannot start.
 */
export type WaitEdgeKind = "dependency" | "parent" | "nested" | "room" | "reservation" | "group";

/** One edge of the graph of the waits: the job `from` waits for the job `to`. */
export interface WaitEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: WaitEdgeKind;
}

/** The result of the explain query. */
export interface Explanation {
  /** The time of the query, in milliseconds. */
  readonly now: number;
  /** The reasons of each waiting job, in the order of the state. */
  readonly waits: readonly JobWait[];
  /** With a policy: the jobs that a tick at `now` starts, in their order. Without a policy: an empty list. */
  readonly starts: readonly string[];
  /** The job that has the reservation, or `null`. */
  readonly reservation: string | null;
  /** The top jobs of the running trees in a safe order. */
  readonly order: readonly string[];
  /** The top jobs of the running trees that no safe order reaches. A drop of a capacity can make them. */
  readonly unsafe: readonly string[];
  /** The edges of the graph of the waits. */
  readonly edges: readonly WaitEdge[];
  /** Each cycle of the graph: a set of two or more jobs that wait for each other, with sorted ids. */
  readonly cycles: readonly (readonly string[])[];
  /**
   * The jobs that do not start or end in a projection of the engine. In the projection, no job comes.
   * Each running job ends when its nested jobs ended. Each tick starts the ready jobs in the order of the state.
   */
  readonly stuck: readonly string[];
}

/** The options of the explain query. */
export interface ExplainOptions {
  /** The policy. With a policy, the query gives the starts of a tick, and the reason `policy`. */
  readonly policy?: PolicySpec | undefined;
  /** The definitions of the policies. The default has the policies of the package. */
  readonly registry?: PolicyRegistry | undefined;
}

/** A policy that starts the first ready job. The projection of the stuck jobs uses it. */
const FIRST: ResolvedPolicy = {
  definition: { kind: "first", params: [], next: (view) => (view.ready[0] === undefined ? null : { job: view.ready[0].id }) },
  params: {},
};

/**
 * This function gives the jobs that do not start or end in a projection of the engine. In the projection, no job comes.
 * Each running job with no live nested job ends. Each tick starts the ready jobs in the order of the state.
 * The projection is after the end of each loan, so the first tick takes each loan back.
 */
function stuckJobs(state: SchedulerState, now: number): string[] {
  let current = state;
  const at = Math.max(now, ...state.running.map((run) => Math.max(run.start, run.loan?.until ?? run.start)));
  const limit = 2 * (state.waiting.length + state.running.length) + 2;
  for (let round = 0; round < limit; round += 1) {
    const result = tickWith(current, FIRST, at);
    current = result.state;
    const parents = new Set([...current.waiting, ...current.running.map((run) => run.job)].map((job) => job.parent));
    const leaves = current.running.filter((run) => !parents.has(run.job.id));
    if (result.picks.length === 0 && leaves.length === 0) break;
    for (const run of leaves) current = applyEvent(current, { type: "end", at, job: run.job.id });
  }
  return [...current.running.map((run) => run.job.id), ...current.waiting.map((job) => job.id)];
}

/**
 * This function explains a state at one time. It gives the reasons of each waiting job, the reservation and the safe order.
 * It also gives the graph of the waits with its cycles, and the stuck jobs. It is pure.
 *
 * - A cycle is a set of jobs that wait for each other. A cycle with a `room` edge is a deadlock only when no order of
 *   ends frees the room. A state with a safe order has no deadlock.
 * - The list `stuck` tells the jobs that do not start or end when no job comes. With true claims and the tick of the
 *   package, it is empty.
 * - The query first takes the loans back that end at `now`, as a tick does. A job that such a loan stopped is a waiting job here.
 *
 * @param before - The state.
 * @param now - The time of the query, in milliseconds.
 * @param options - The policy, for the starts of a tick and the reason `policy`.
 * @throws RangeError when the time is not finite or the policy has a problem
 */
export function explain(before: SchedulerState, now: number, options: ExplainOptions = {}): Explanation {
  if (typeof now !== "number" || !Number.isFinite(now)) throw new RangeError("The time of a query is a finite number.");
  const { state } = takeLoansBack(before, now);
  const running = new Map(state.running.map((run) => [run.job.id, run.job]));
  const room = roomOf(capacityOf(state.resources), [...running.values()], borrowersOf(state.running));
  const done = new Set(state.ended.filter((record) => record.done && record.end <= now).map((record) => record.id));
  const gate = startGate(state, openJobs(state, now), state.running, now);
  const starts =
    options.policy === undefined ? [] : tickWith(state, resolvePolicy(options.policy, options.registry ?? POLICIES), now).picks.map((pick) => pick.job);
  const started = new Set(starts);
  const ready = new Set(gate.ready.map((job) => job.id));
  const edges: WaitEdge[] = [];
  const holders = (resources: readonly string[], root: string): string[] =>
    room.trees.filter((tree) => tree.root !== root && resources.some((key) => (tree.holds[key] ?? 0) > 0)).map((tree) => tree.root);
  const waits = state.waiting.map((job): JobWait => {
    const reasons: WaitReason[] = [];
    for (const dep of job.deps) {
      if (done.has(dep)) continue;
      reasons.push({ kind: "dependency", job: dep });
      edges.push({ from: job.id, to: dep, kind: "dependency" });
    }
    if (job.parent !== undefined && !running.has(job.parent)) {
      reasons.push({ kind: "parent", job: job.parent });
      edges.push({ from: job.id, to: job.parent, kind: "parent" });
    }
    const facts = gate.facts.get(job.id);
    if (facts !== undefined && !started.has(job.id)) {
      for (const over of facts.over) reasons.push({ kind: "capacity", resource: over.resource, claim: over.claim, capacity: over.capacity });
      for (const short of facts.short) reasons.push({ kind: "room", resource: short.resource, amount: short.amount, free: short.free });
      if (facts.over.length === 0 && facts.short.length > 0) {
        for (const to of holders(facts.short.map((short) => short.resource), facts.root)) edges.push({ from: job.id, to, kind: "room" });
      }
      if (!facts.safe) {
        reasons.push({ kind: "safe-order" });
        if (facts.over.length === 0 && facts.short.length === 0) for (const to of holders(Object.keys(facts.claim), facts.root)) edges.push({ from: job.id, to, kind: "room" });
      }
      if (gate.held.has(job.id) && gate.reservation !== null) {
        reasons.push({ kind: "reservation", job: gate.reservation.id });
        edges.push({ from: job.id, to: gate.reservation.id, kind: "reservation" });
      }
      if (gate.inLoan.has(job.id) && job.parent !== undefined) reasons.push({ kind: "loan", job: job.parent });
      if (options.policy !== undefined && ready.has(job.id)) reasons.push({ kind: "policy" });
    }
    return { job: job.id, reasons };
  });
  // A job of a group waits for each job of the group that has a reason of its own to wait.
  const own = new Set(waits.filter((wait) => wait.reasons.some((reason) => reason.kind === "dependency" || reason.kind === "parent" || reason.kind === "reservation")).map((wait) => wait.job));
  const grouped = state.waiting.map((job, index): JobWait => {
    const wait = waits[index] as JobWait;
    if (typeof job.group !== "string" || own.has(job.id) || ready.has(job.id)) return wait;
    const jobs = state.waiting.filter((member) => member.group === job.group && member.id !== job.id && own.has(member.id)).map((member) => member.id);
    if (jobs.length === 0) return wait;
    for (const to of jobs) edges.push({ from: job.id, to, kind: "group" });
    return { job: job.id, reasons: [...wait.reasons, { kind: "group", group: job.group, jobs }] };
  });
  for (const job of [...state.waiting, ...running.values()]) {
    if (job.parent !== undefined && running.has(job.parent)) edges.push({ from: job.parent, to: job.id, kind: "nested" });
  }
  const out = new Map<string, string[]>();
  for (const edge of edges) out.set(edge.from, [...(out.get(edge.from) ?? []), edge.to]);
  const ids = [...new Set([...state.waiting.map((job) => job.id), ...running.keys()])];
  const cycles = stronglyConnectedComponents(ids, (id) => out.get(id) ?? [])
    .filter((component) => component.length > 1)
    .map((component) => [...component].sort())
    .sort((left, right) => (left.join(" ") < right.join(" ") ? -1 : 1));
  const { order, rest } = safeOrder(room.lasting.trees, room.capacity);
  // A tree that is not in the safe order ends with no more room, so it can come first.
  const lasting = new Set([...order, ...rest]);
  const first = room.trees.flatMap((tree) => (lasting.has(tree.root) ? [] : [tree.root]));
  return { now, waits: grouped, starts, reservation: gate.reservation?.id ?? null, order: [...first, ...order], unsafe: rest, edges, cycles, stuck: stuckJobs(state, now) };
}
