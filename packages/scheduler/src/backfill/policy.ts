/**
 * The EASY backfill policy of the scheduler engine. The base order is first in first out.
 *
 * - The first job of the order that cannot start is the head. The head gets a reservation at its shadow time.
 * - The shadow time is the estimated end of the running trees that free the room of the claim of the head.
 * - A later job starts only when its estimated end is not after the shadow time, or when its claim fits in the extra room.
 * - The extra room is the free room at the shadow time less the claim of the head. So no backfill job delays the head.
 */
import type { SpaceParam } from "@mark1russell7/strategy-space";
import type { Job } from "../model.ts";
import { numberParam, type PolicyChoice, type PolicyDefinition, type PolicyParams, type PolicyView } from "../policy.ts";
import { ranked } from "../rank.ts";
import { addTo, capacityOf, freeOf, roomOf, rootOf, startFacts, type Amounts, type Room } from "../room.ts";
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
}

/** This function tells if each positive amount of a record fits in the room `room`. */
function fitsIn(amounts: Amounts, room: Amounts): boolean {
  return Object.entries(amounts).every(([key, amount]) => !(amount > 0) || amount <= (room[key] ?? 0));
}

/**
 * This function gives the shadow time and the extra room of a head job, or `undefined` when its claim is above the capacity.
 * It frees the holds of the running trees in the order of their estimated ends, until the claim of the head fits.
 */
function shadowOf(room: Room, head: Job, ends: ReadonlyMap<string, number>, now: number): Reservation | undefined {
  const facts = startFacts(room, head);
  if (facts.over.length > 0) return undefined;
  const free: Record<string, number> = {};
  for (const resource of Object.keys(room.capacity)) free[resource] = freeOf(room, resource);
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
    reservation = shadowOf(room, job, ends, view.now);
    if (reservation !== undefined) break;
  }
  return { order, room, reservation, endOf: (job) => view.now + rest(job, 0) };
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
    if (endOf(job) <= reservation.time || fitsIn(startFacts(room, job).claim, reservation.extra)) return { job: job.id };
  }
  return null;
}

/**
 * The EASY backfill policy. The base order is first in first out. The first job that cannot start gets a reservation.
 *
 * - The reservation is at the shadow time: the estimated end of the running trees that free the room of the claim of the head.
 * - A later job starts when its estimated end is not after the shadow time, or when its claim fits in the extra room.
 * - A nested job, and a job that a running job waits for, start also before the shadow time. So each running tree can end.
 * - The estimate of a job is a quantile of the law of the rest of its size. The unit of the sizes is `unitMs`.
 */
export const BACKFILL_POLICY: PolicyDefinition = { kind: "backfill", params: BACKFILL_PARAMS, next: backfill };
