/**
 * The backfill policies of the scheduler engine. The base order is first in first out.
 *
 * The EASY backfill gives a reservation to the head only:
 *
 * - The first job of the order that cannot start is the head. The head gets a reservation at its shadow time.
 * - The shadow time is the estimated end of the running trees that free the room of the claim of the head.
 * - A later job starts only when its estimated end is not after the shadow time, or when its claim fits in the extra room.
 * - The extra room is the free room at the shadow time less the claim of the head. So no backfill job delays the head.
 *
 * The conservative backfill gives a reservation to each job:
 *
 * - The plan of the room has the claim of each running tree until its estimated end.
 * - Each job of the order gets the earliest time at which its claim fits in the plan for its estimated size.
 *   Its claim then goes into the plan. So a later job does not take the room of an earlier job.
 * - A ready job starts when its reservation is at the time of the view. So no start delays the reservation of a waiting job.
 *
 * A job of a group has the reservation of its group. Each job of the group gets the same time, and each job keeps its claim until its own end.
 */
import type { SpaceParam } from "@mark1russell7/strategy-space";
import type { Job } from "../model.ts";
import { NO_HISTORY, numberParam, type PolicyChoice, type PolicyDefinition, type PolicyParams, type PolicyView } from "../policy.ts";
import { ranked } from "../rank.ts";
import { addTo, capacityOf, freeOf, groupStartFacts, roomOf, rootOf, startFacts, type Amounts, type Room, type StartFacts } from "../room.ts";
import { ESTIMATE_PARAMS, UNIT_PARAM, doneTimes, probabilityOf } from "../single-queue/policy.ts";
import { sizeRemaining } from "../size.ts";

/** The reservation of the head job. */
export interface Reservation {
  /** The head job: the first job of the base order that cannot start, of the top level, with a claim that fits the capacity. */
  readonly head: Job;
  /** The shadow time: the estimated time at which the claim of the head fits, in milliseconds. */
  readonly time: number;
  /** The extra room: the free room at the shadow time less the claim of the head, by resource. */
  readonly extra: Amounts;
}

/** The facts of one decision of the backfill policy. */
interface Plan {
  /** The ready jobs and the blocked jobs, in the base order. */
  readonly order: readonly Job[];
  readonly room: Room;
  readonly reservation: Reservation | undefined;
  /** This function gives the estimated end of a job that starts at the time of the view, in milliseconds. */
  readonly endOf: (job: Job) => number;
  /** The estimated end of each running tree, by the id of its top job, in milliseconds. */
  readonly ends: ReadonlyMap<string, number>;
}

/** This function gives the jobs of the group of a job in a list, in the order of the list. A job alone gives a list of one job. */
function unitOf(order: readonly Job[], job: Job): readonly Job[] {
  if (typeof job.group !== "string") return [job];
  const members = order.filter((each) => each.group === job.group);
  return members.length > 1 ? members : [job];
}

/** This function gives the facts of the start of a job, or of the start of the jobs of a group together. */
function factsOf(room: Room, unit: readonly Job[]): StartFacts {
  const [first] = unit;
  if (first === undefined) throw new RangeError("A start needs at least one job.");
  return unit.length > 1 ? groupStartFacts(room, unit) : startFacts(room, first);
}

/** This function tells if each positive amount of a record fits in the room `room`. */
function fitsIn(amounts: Amounts, room: Amounts): boolean {
  return Object.entries(amounts).every(([key, amount]) => !(amount > 0) || amount <= (room[key] ?? 0));
}

/** This function gives the sum of two records of amounts. */
function plus(room: Amounts, more: Amounts | undefined): Amounts {
  if (more === undefined) return room;
  const sum: Record<string, number> = { ...room };
  addTo(sum, more);
  return sum;
}

/**
 * This function gives the shadow time and the extra room of a head job, or `undefined` when its claim is above the capacity.
 * It frees the holds of the running trees in the order of their estimated ends, until the claim of the head fits.
 * The room of the head has its reserve from the start.
 * The facts are the facts of the start of the head, or of the start of its group.
 */
function shadowOf(room: Room, head: Job, facts: StartFacts, ends: ReadonlyMap<string, number>, now: number): Reservation | undefined {
  if (facts.over.length > 0) return undefined;
  const free: Record<string, number> = {};
  for (const resource of Object.keys(room.capacity)) free[resource] = freeOf(room, resource) + (facts.reserve?.[resource] ?? 0);
  const reservation = (time: number): Reservation => ({ head, time, extra: Object.fromEntries(Object.entries(free).map(([key, value]) => [key, value - (facts.claim[key] ?? 0)])) });
  if (fitsIn(facts.claim, free)) return reservation(now);
  const trees = room.trees.map((tree) => ({ tree, end: Math.max(now, ends.get(tree.root) ?? now) })).sort((a, b) => a.end - b.end || (a.tree.root < b.tree.root ? -1 : 1));
  for (const { tree, end } of trees) {
    addTo(free, tree.holds);
    if (fitsIn(facts.claim, free)) return reservation(end);
  }
  return undefined;
}

/**
 * The params of the backfill policy: the params of the estimate, and the unit of the sizes (`unitMs`).
 * The estimate of a job is a quantile of the law of the rest of its size.
 */
const BACKFILL_PARAMS: readonly SpaceParam[] = [...ESTIMATE_PARAMS, UNIT_PARAM];

/** This function gives the facts of one decision of the backfill policy. */
function planOf(view: PolicyView, params: PolicyParams): Plan {
  const p = probabilityOf(params);
  const unitMs = numberParam(params, "unitMs");
  const done = doneTimes(view.ended);
  // The rest of a job: the estimate of its size less its done part, in milliseconds.
  const rest = (job: Job, ranMs: number): number => sizeRemaining(job.size, Math.max(0, ranMs + (done.get(job.id) ?? 0)) / unitMs, p, view.seed) * unitMs;
  const room = roomOf(capacityOf(view.resources), view.running.map((run) => run.job));
  const ends = new Map<string, number>();
  for (const run of view.running) {
    const root = rootOf(room, run.job);
    ends.set(root, Math.max(ends.get(root) ?? view.now, view.now + rest(run.job, view.now - run.start)));
  }
  const ready = new Set(view.ready.map((job) => job.id));
  const order = ranked([...view.ready, ...(view.blocked ?? [])], () => []);
  let reservation: Reservation | undefined;
  for (const job of order) {
    // A nested job is not a head, and a head whose claim is above the capacity gets no reservation.
    if (ready.has(job.id) || job.parent !== undefined) continue;
    reservation = shadowOf(room, job, factsOf(room, unitOf(order, job)), ends, view.now);
    if (reservation !== undefined) break;
  }
  return { order, room, reservation, endOf: (job) => view.now + rest(job, 0), ends };
}

/**
 * This function gives the reservation of the head job of a view under the backfill policy, or `undefined` when no job has one.
 * The head is the first job of the base order that cannot start, of the top level, with a claim that fits the capacity.
 *
 * @param view - The view of one pick.
 * @param params - The resolved params of the backfill policy.
 */
export function reservationOf(view: PolicyView, params: PolicyParams): Reservation | undefined {
  return planOf(view, params).reservation;
}

/** This function gives the next job of the backfill policy. */
function backfill(view: PolicyView, params: PolicyParams): PolicyChoice | null {
  const { order, room, reservation, endOf } = planOf(view, params);
  const ready = new Set(view.ready.map((job) => job.id));
  const needed = new Set(view.needed ?? []);
  let passed = false;
  for (const job of order) {
    if (job.id === reservation?.head.id) passed = true;
    if (!ready.has(job.id)) continue;
    // A job before the head starts in the base order. A nested job, and a job that a running job waits for, start at once.
    if (!passed || reservation === undefined || job.parent !== undefined || needed.has(job.id)) return { job: job.id };
    // A group starts together: its last estimated end and the sum of its claims decide.
    const unit = unitOf(order, job);
    const { claim, reserve } = factsOf(room, unit);
    if (Math.max(...unit.map(endOf)) <= reservation.time || fitsIn(claim, plus(reservation.extra, reserve))) return { job: job.id };
  }
  return null;
}

/**
 * The least length of a piece of the plan, in milliseconds. A job with an estimate of 0 holds its room for this length.
 * So the plan has the same piece for the reservation of a job and for the run of the job after its start.
 */
const LEAST_MS = 1;

/** The claim of one tree in the plan of the conservative backfill, from its start to its estimated end. */
interface Piece {
  readonly start: number;
  readonly end: number;
  readonly claim: Amounts;
}

/** The claim and the estimated length of one job of a reservation, in milliseconds. */
interface Part {
  readonly claim: Amounts;
  readonly length: number;
}

/** This function tells if the parts of a reservation fit in the plan from the time `time`. Each part keeps its claim for its length. */
function fitsAt(capacity: Amounts, pieces: readonly Piece[], parts: readonly Part[], time: number): boolean {
  const longest = Math.max(0, ...parts.map((part) => part.length));
  // The free room changes only at the bounds of the pieces. So the check reads the start and each bound in the window.
  const times = [time, ...pieces.flatMap((piece) => [piece.start, piece.end]).filter((at) => at > time && at < time + longest)];
  for (const at of times) {
    const free: Record<string, number> = { ...capacity };
    for (const piece of pieces) {
      if (piece.start <= at && at < piece.end) for (const [key, value] of Object.entries(piece.claim)) free[key] = (free[key] ?? 0) - value;
    }
    const demand: Record<string, number> = {};
    for (const part of parts) if (at < time + part.length) addTo(demand, part.claim);
    if (!fitsIn(demand, free)) return false;
  }
  return true;
}

/** This function gives the earliest time, from the time of the view, at which the parts of a reservation fit in the plan. */
function earliestFit(capacity: Amounts, pieces: readonly Piece[], parts: readonly Part[], now: number): number {
  const times = [...new Set([now, ...pieces.map((piece) => piece.end).filter((end) => end > now)])].sort((a, b) => a - b);
  for (const time of times) if (fitsAt(capacity, pieces, parts, time)) return time;
  return Number.POSITIVE_INFINITY;
}

/** The result of the walk of the conservative backfill over the base order. */
interface Walk {
  /** The job that starts, or `null`. */
  readonly choice: Job | null;
  /** The time of the reservation of each job that the walk placed, by id. */
  readonly times: ReadonlyMap<string, number>;
}

/**
 * This function walks the base order of the conservative backfill. Each job gets the earliest time at which its claim fits
 * in the plan, and its claim then goes into the plan. With `stop`, the walk stops at the first job that starts.
 *
 * - A nested job gets no reservation, because its room is in the claim of its tree.
 * - A job whose claim is above the capacity gets no reservation.
 * - The jobs of a group get one time, and each job keeps its claim until its own estimated end.
 * - Each piece of the plan holds its claim for at least `LEAST_MS`, also a running tree whose estimated end is past.
 */
function walk(view: PolicyView, params: PolicyParams, stop: boolean): Walk {
  const { order, room, endOf, ends } = planOf(view, params);
  const ready = new Set(view.ready.map((job) => job.id));
  const needed = new Set(view.needed ?? []);
  const pieces: Piece[] = room.trees.map((tree) => ({ start: view.now, end: Math.max(view.now + LEAST_MS, ends.get(tree.root) ?? view.now), claim: tree.claim }));
  const times = new Map<string, number>();
  const placed = new Set<string>();
  for (const job of order) {
    if (placed.has(job.id)) continue;
    // A nested job, and a job that a running job waits for, start at once. So each running tree can end.
    if (stop && ready.has(job.id) && (job.parent !== undefined || needed.has(job.id))) return { choice: job, times };
    if (job.parent !== undefined) continue;
    const unit = unitOf(order, job);
    for (const member of unit) placed.add(member.id);
    const { over, reserve } = factsOf(room, unit);
    if (over.length > 0) continue;
    const parts = unit.map((member) => ({ claim: startFacts(room, member).claim, length: Math.max(LEAST_MS, endOf(member) - view.now) }));
    const time = earliestFit(plus(room.capacity, reserve), pieces, parts, view.now);
    for (const member of unit) times.set(member.id, time);
    if (stop && time === view.now && ready.has(job.id)) return { choice: job, times };
    for (const part of parts) pieces.push({ start: time, end: time + part.length, claim: part.claim });
  }
  return { choice: null, times };
}

/**
 * This function gives the time of the reservation of each job of a view under the conservative backfill, by id.
 * A nested job and a job whose claim is above the capacity have no reservation.
 *
 * @param view - The view of one pick.
 * @param params - The resolved params of the conservative backfill policy.
 */
export function reservationsOf(view: PolicyView, params: PolicyParams): ReadonlyMap<string, number> {
  return walk(view, params, false).times;
}

/** This function gives the next job of the conservative backfill policy. */
function conservative(view: PolicyView, params: PolicyParams): PolicyChoice | null {
  const { choice } = walk(view, params, true);
  return choice === null ? null : { job: choice.id };
}

/**
 * The EASY backfill policy. The base order is first in first out. The first job that cannot start gets a reservation.
 *
 * - The reservation is at the shadow time: the estimated end of the running trees that free the room of the claim of the head.
 * - A later job starts when its estimated end is not after the shadow time, or when its claim fits in the extra room.
 * - A nested job, and a job that a running job waits for, start also before the shadow time. So each running tree can end.
 * - The estimate of a job is a quantile of the law of the rest of its size. The unit of the sizes is `unitMs`.
 */
export const BACKFILL_POLICY: PolicyDefinition = { kind: "backfill", params: BACKFILL_PARAMS, next: backfill, historyMs: NO_HISTORY };

/**
 * The conservative backfill policy. The base order is first in first out. Each job gets a reservation, in the base order.
 *
 * - The plan of the room has the claim of each running tree until its estimated end, and the claim of each reservation.
 * - The reservation of a job is the earliest time at which its claim fits in the plan for its estimated size.
 * - A job with a `reserve` fits above the capacity. The plan has its full claim, so no other job has a place beside it until it ends.
 * - A ready job starts when its reservation is at the time of the view. So no start delays the reservation of a waiting job.
 * - A nested job, and a job that a running job waits for, start at once. So each running tree can end.
 * - The params are the params of the backfill policy: the estimate of a job, and the unit of the sizes (`unitMs`).
 */
export const CONSERVATIVE_BACKFILL_POLICY: PolicyDefinition = { kind: "conservative-backfill", params: BACKFILL_PARAMS, next: conservative, historyMs: NO_HISTORY };
