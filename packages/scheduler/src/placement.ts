/**
 * The machine of a job in a pool of machines, as a pure function. Each machine has its own resources, and a job has a home: the
 * machine that holds its files. The function reads no clock and no machine: a host gives the free amounts and the times.
 *
 * - The home wins when it has the room. A move costs the copy of the files, and it gives nothing in that case.
 * - Another machine wins only when the job is ready there strictly before it is ready at home. The time of the copy counts.
 * - A machine in another zone, or with too small a capacity, is not a candidate. A zone keeps the files of a job at one place.
 * - The order of the machines in the input does not change the answer: equal times go to the machine with the first id.
 */

/** The amounts of the resources, by the id of the resource. A resource with no amount has the amount 0. */
export type PlacementAmounts = Readonly<Record<string, number>>;

/** A job that looks for a machine. */
export interface PlacementJob {
  /** The id of the machine that holds the files of the job. */
  readonly home: string;
  /** The amount of each resource that the job takes. */
  readonly needs: PlacementAmounts;
  /** The zone that the files of the job cannot leave. A job with no zone can go to each machine. */
  readonly zone?: string | undefined;
}

/** A machine of the pool, with its room at the time of the question. */
export interface PlacementMachine {
  readonly id: string;
  /** The zone of the machine. */
  readonly zone?: string | undefined;
  /** The full amount of each resource. */
  readonly capacity: PlacementAmounts;
  /** The free amount of each resource. */
  readonly free: PlacementAmounts;
  /** The expected time until the machine has the room for the job, in milliseconds. It is `null` when nobody knows it. */
  readonly roomMs: number | null;
  /** The time to copy the files of the job from its home to the machine, in milliseconds. The function ignores it for the home. */
  readonly copyMs: number;
}

/** The input of a placement. */
export interface PlacementInput {
  readonly job: PlacementJob;
  /** The machines of the pool, with the home of the job. */
  readonly machines: readonly PlacementMachine[];
}

/**
 * The state of a machine for one job. `room`: the job can start after the copy. `wait`: the job waits for the room, for a known time.
 * `unknown`: the job waits, and nobody knows the time. `zone`: the machine is in another zone. `small`: its capacity is too small.
 */
export type PlacementFit = "room" | "wait" | "unknown" | "zone" | "small";

/** One machine of the answer. */
export interface PlacementOption {
  readonly machine: string;
  readonly fit: PlacementFit;
  /** The time until the job can start on the machine, with the copy, in milliseconds. It is `null` when there is no such time. */
  readonly readyMs: number | null;
}

/**
 * The rule that gave the answer. `home-room`: the home has the room. `home-wait`: the job waits at home, because no other machine is
 * earlier. `earlier`: the job is ready on another machine before it is ready at home. `none`: no machine has a known time.
 */
export type PlacementCause = "home-room" | "home-wait" | "earlier" | "none";

/** The answer of a placement. */
export interface Placement {
  /** The machine of the job, or `null`. */
  readonly machine: string | null;
  readonly cause: PlacementCause;
  /** The time until the job can start on that machine, or `null`. */
  readonly readyMs: number | null;
  /** Each machine of the input, in the order of the ids. */
  readonly options: readonly PlacementOption[];
}

function isAmount(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/** This function refuses an amount that is not a finite number of 0 or more. */
function checkAmounts(amounts: PlacementAmounts, owner: string): void {
  for (const [resource, amount] of Object.entries(amounts)) {
    if (!isAmount(amount)) throw new RangeError(`${owner} has an amount of ${resource} that is not a finite number of 0 or more.`);
  }
}

function checkInput({ job, machines }: PlacementInput): void {
  checkAmounts(job.needs, "The job");
  const ids = new Set<string>();
  for (const machine of machines) {
    const owner = `The machine ${machine.id}`;
    if (ids.has(machine.id)) throw new RangeError(`${owner} is two times in the input.`);
    ids.add(machine.id);
    checkAmounts(machine.capacity, owner);
    checkAmounts(machine.free, owner);
    if (machine.roomMs !== null && !isAmount(machine.roomMs)) throw new RangeError(`${owner} has a time to its room that is not a finite number of 0 or more.`);
    if (!isAmount(machine.copyMs)) throw new RangeError(`${owner} has a copy time that is not a finite number of 0 or more.`);
  }
  if (!ids.has(job.home)) throw new RangeError(`The home ${job.home} of the job is not a machine of the input.`);
}

/** This function tells if the amounts cover the needs. An id reads only an own field, so an id `toString` is safe. */
function covers(amounts: PlacementAmounts, needs: PlacementAmounts): boolean {
  return Object.entries(needs).every(([resource, need]) => need <= (Object.hasOwn(amounts, resource) ? (amounts[resource] ?? 0) : 0));
}

function optionOf(job: PlacementJob, machine: PlacementMachine): PlacementOption {
  const copyMs = machine.id === job.home ? 0 : machine.copyMs;
  const option = (fit: PlacementFit, readyMs: number | null): PlacementOption => ({ machine: machine.id, fit, readyMs });
  if (job.zone !== undefined && machine.zone !== job.zone) return option("zone", null);
  if (!covers(machine.capacity, job.needs)) return option("small", null);
  if (covers(machine.free, job.needs)) return option("room", copyMs);
  return machine.roomMs === null ? option("unknown", null) : option("wait", machine.roomMs + copyMs);
}

/**
 * This function gives the machine of a job, the rule that chose it and the state of each machine.
 *
 * The answer is a proposal for one job at one time. It takes no room: a host takes the room on the machine, and it asks again when
 * the machine refuses.
 *
 * @throws RangeError when an amount or a time is not a finite number of 0 or more. It also throws when a machine is two times in the
 * input, or when the home is not in the input.
 */
export function placeJob(input: PlacementInput): Placement {
  checkInput(input);
  const { job, machines } = input;
  const options = machines.map((machine) => optionOf(job, machine)).sort((a, b) => (a.machine < b.machine ? -1 : 1));
  const home = options.find((option) => option.machine === job.home);
  const answer = (option: PlacementOption, cause: PlacementCause): Placement => ({ machine: option.machine, cause, readyMs: option.readyMs, options });
  if (home?.fit === "room") return answer(home, "home-room");
  let best: PlacementOption | undefined;
  for (const option of options) {
    if (option === home || option.readyMs === null) continue;
    if (best === undefined || option.readyMs < (best.readyMs ?? Infinity)) best = option;
  }
  if (best !== undefined && (best.readyMs ?? Infinity) < (home?.readyMs ?? Infinity)) return answer(best, "earlier");
  if (home?.fit === "wait" || home?.fit === "unknown") return answer(home, "home-wait");
  return { machine: null, cause: "none", readyMs: null, options };
}
