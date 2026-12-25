/**
 * The room of the running jobs and the safe order. A job of the top level and its nested jobs make one tree.
 * A nested job takes the unused needs of its parent first. So a tree holds the larger of two amounts:
 * the needs of its top job, and the sum of the holds of its nested jobs. The claim of a tree is the most that it holds.
 *
 * The safe order is the rule of the banker. Each tree in the order gets the rest of its claim from the free amounts.
 * It also gets the holds of the trees before it. When such an order holds all running trees, no tree waits for ever.
 */
import type { Job, Resource } from "./model.ts";

/** The amounts of the resources, by the id of each resource. */
export type Amounts = Readonly<Record<string, number>>;

/** The facts of one tree of running jobs. */
export interface TreeRoom {
  /** The id of the job of the top level. */
  readonly root: string;
  /** The amounts that the tree takes from the resources. */
  readonly holds: Amounts;
  /** The most that the tree holds: its claim, and not below its holds. */
  readonly claim: Amounts;
}

/** The room of the running jobs at one time. */
export interface Room {
  /** The capacity of each resource. */
  readonly capacity: Amounts;
  /** The running jobs. */
  readonly running: readonly Job[];
  /** The trees of the running jobs, in the order of the starts of their top jobs. */
  readonly trees: readonly TreeRoom[];
  /** The sum of the holds of the trees, for each resource. */
  readonly used: Amounts;
  /** The top jobs of the trees that a safe order reaches. */
  readonly finishable: ReadonlySet<string>;
}

/** One resource that does not have the free amount for a start. */
export interface Short {
  readonly resource: string;
  /** The amount that the start takes from the resource. */
  readonly amount: number;
  /** The free amount of the resource before the start. */
  readonly free: number;
}

/** One resource that is smaller than the claim of a tree, so the tree does not get its claim at any time. */
export interface Over {
  readonly resource: string;
  /** The claim of the tree. */
  readonly claim: number;
  readonly capacity: number;
}

/** The facts of the start of one job. */
export interface StartFacts {
  /** The id of the top job of the tree of the job. A job of the top level is its own top job. */
  readonly root: string;
  /** The amounts that the start takes from the free amounts. */
  readonly draw: Amounts;
  /** The claim of the tree after the start. */
  readonly claim: Amounts;
  /** The resources that do not have the free amount for the start. */
  readonly short: readonly Short[];
  /** The resources that are smaller than the claim of the tree after the start. */
  readonly over: readonly Over[];
  /** With `true`, a safe order keeps each tree that it reached before the start, and it reaches the tree of a new top job. */
  readonly safe: boolean;
}

/** This function gives the amounts of a record, with each bad or negative amount as 0. */
function amountsOf(record: Readonly<Record<string, unknown>> | undefined): Record<string, number> {
  const amounts: Record<string, number> = {};
  if (typeof record !== "object" || record === null) return amounts;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) amounts[key] = value;
  }
  return amounts;
}

/** This function gives the larger amount of each resource of two records. */
function larger(left: Amounts, right: Amounts): Record<string, number> {
  const out: Record<string, number> = { ...left };
  for (const [key, value] of Object.entries(right)) if (value > (out[key] ?? 0)) out[key] = value;
  return out;
}

/** This function adds the amounts of a record to a sum. */
export function addTo(sum: Record<string, number>, amounts: Amounts): void {
  for (const [key, value] of Object.entries(amounts)) sum[key] = (sum[key] ?? 0) + value;
}

/** This function tells if two records have the same amounts. */
function same(left: Amounts, right: Amounts): boolean {
  for (const key of Object.keys(left)) if (left[key] !== (right[key] ?? 0)) return false;
  for (const key of Object.keys(right)) if (right[key] !== (left[key] ?? 0)) return false;
  return true;
}

/** This function gives the trees of a list of running jobs. A job whose parent does not run is the top job of its tree. */
function treesOf(running: readonly Job[]): TreeRoom[] {
  const ids = new Set(running.map((job) => job.id));
  const children = new Map<string, Job[]>();
  const roots: Job[] = [];
  for (const job of running) {
    if (typeof job.parent === "string" && job.parent !== job.id && ids.has(job.parent)) children.set(job.parent, [...(children.get(job.parent) ?? []), job]);
    else roots.push(job);
  }
  const reached = new Set<string>();
  // The holds and the claim of a job and its nested jobs. A loop of parents is a problem of the state: the walk stops there.
  const walk = (job: Job): { readonly holds: Amounts; readonly claim: Amounts } => {
    reached.add(job.id);
    const needs = amountsOf(job.needs);
    const below = { holds: {} as Record<string, number>, claim: {} as Record<string, number> };
    for (const child of children.get(job.id) ?? []) {
      if (reached.has(child.id)) continue;
      const room = walk(child);
      addTo(below.holds, room.holds);
      addTo(below.claim, room.claim);
    }
    const holds = larger(needs, below.holds);
    return { holds, claim: larger(larger(larger(needs, amountsOf(job.claim)), below.claim), holds) };
  };
  const trees: TreeRoom[] = [];
  for (const root of roots) trees.push({ root: root.id, ...walk(root) });
  // The jobs of a loop of parents have no top job. Each such job is the top job of its own tree.
  for (const job of running) if (!reached.has(job.id)) trees.push({ root: job.id, ...walk(job) });
  return trees;
}

/**
 * This function gives the safe order of trees: the reduction of the banker. A tree comes next in the order when the
 * rest of its claim fits. It fits in the free amounts and in the holds of the trees before it.
 * The set of the trees in the order does not depend on the order of the list. More free room does not stop a tree.
 *
 * @returns The trees in the order, and the trees that no order reaches.
 */
export function safeOrder(trees: readonly TreeRoom[], capacity: Amounts): { readonly order: readonly string[]; readonly rest: readonly string[] } {
  const work: Record<string, number> = { ...capacity };
  for (const tree of trees) for (const [key, value] of Object.entries(tree.holds)) work[key] = (work[key] ?? 0) - value;
  const order: string[] = [];
  let pending = [...trees];
  for (let moved = true; moved && pending.length > 0; ) {
    moved = false;
    const next: TreeRoom[] = [];
    for (const tree of pending) {
      const fits = Object.entries(tree.claim).every(([key, claim]) => claim - (tree.holds[key] ?? 0) <= 0 || claim - (tree.holds[key] ?? 0) <= (work[key] ?? 0));
      if (!fits) {
        next.push(tree);
        continue;
      }
      addTo(work, tree.holds);
      order.push(tree.root);
      moved = true;
    }
    pending = next;
  }
  return { order, rest: pending.map((tree) => tree.root) };
}

/** This function gives the capacity of each resource. */
export function capacityOf(resources: readonly Resource[]): Amounts {
  const capacity: Record<string, number> = {};
  for (const resource of resources) capacity[resource.id] = Math.max(0, resource.capacity);
  return capacity;
}

/** This function gives the room of a list of running jobs. */
export function roomOf(capacity: Amounts, running: readonly Job[]): Room {
  const trees = treesOf(running);
  const used: Record<string, number> = {};
  for (const tree of trees) addTo(used, tree.holds);
  return { capacity, running, trees, used, finishable: new Set(safeOrder(trees, capacity).order) };
}

/** This function gives the free amount of a resource: its capacity less the holds of the trees. It can be below 0. */
export function freeOf(room: Room, resource: string): number {
  return (room.capacity[resource] ?? 0) - (room.used[resource] ?? 0);
}

/** This function gives the id of the top job of a job that starts at this time: the first ancestor whose parent does not run. */
export function rootOf(room: Room, job: Job): string {
  // Most jobs have no parent. Such a job is its own top job, so the call makes no map of the running jobs.
  if (typeof job.parent !== "string") return job.id;
  const running = new Map(room.running.map((each) => [each.id, each]));
  const seen = new Set<string>([job.id]);
  let root = job.id;
  for (let parent: string | undefined = job.parent; typeof parent === "string" && running.has(parent) && !seen.has(parent); parent = running.get(parent)?.parent) {
    root = parent;
    seen.add(parent);
  }
  return root;
}

/**
 * This function gives the facts of the start of one job. The facts are the amounts that it takes from the free room,
 * the resources that are short, and the result of the safe order. The function does not examine the dependencies or the parent.
 */
export function startFacts(room: Room, job: Job): StartFacts {
  const root = rootOf(room, job);
  const before = room.trees.find((tree) => tree.root === root);
  // A job of the top level makes a new tree. A nested job changes the tree of its top job only.
  const needs = amountsOf(job.needs);
  const tree =
    before === undefined
      ? { root, holds: needs, claim: larger(larger(needs, amountsOf(job.claim)), needs) }
      : (treesOf([...room.running, job]).find((each) => each.root === root) ?? before);
  const draw: Record<string, number> = {};
  for (const [key, value] of Object.entries(tree.holds)) {
    const more = value - (before?.holds[key] ?? 0);
    if (more > 0) draw[key] = more;
  }
  const short = Object.entries(draw).flatMap(([resource, amount]) => {
    const free = freeOf(room, resource);
    return amount <= free ? [] : [{ resource, amount, free }];
  });
  const over = Object.entries(tree.claim).flatMap(([resource, claim]) => {
    const capacity = room.capacity[resource] ?? 0;
    return claim <= capacity ? [] : [{ resource, claim, capacity }];
  });
  return { root, draw, claim: tree.claim, short, over, safe: safeAfter(room, before, tree) };
}

/** The facts of the start of one job, as `startReader` gives them. */
export interface StartRead {
  /** With `true`, the job is the top job of its tree. The field `root` of the facts can then have the id of an equal job. */
  readonly top: boolean;
  readonly facts: StartFacts;
}

/** The reader of the starts of one tick. It gives the function that reads each job in one room. */
export type StartReader = (room: Room) => (job: Job) => StartRead;

/**
 * This function makes the reader of the starts of one tick. Two jobs of the top level with the same needs and the same claim
 * have the same facts in one room. The reader calculates them one time for each room, so a long queue costs little.
 *
 * The reader knows the needs of a job by the object. Make a new reader for each tick, because a host can change a record between two ticks.
 */
export function startReader(): StartReader {
  const texts = new Map<string, number>();
  const shapes = new Map<unknown, Map<unknown, number>>();
  // The number of the shape of a job: the good amounts of its needs and of its claim, in the order of their keys.
  const shapeOf = (job: Job): number => {
    let claims = shapes.get(job.needs);
    if (claims === undefined) shapes.set(job.needs, (claims = new Map<unknown, number>()));
    let shape = claims.get(job.claim);
    if (shape === undefined) {
      const text = JSON.stringify([Object.entries(amountsOf(job.needs)), Object.entries(amountsOf(job.claim))]);
      shape = texts.get(text) ?? texts.size;
      texts.set(text, shape);
      claims.set(job.claim, shape);
    }
    return shape;
  };
  return (room) => {
    const roots = new Set(room.trees.map((tree) => tree.root));
    const known: (StartRead | undefined)[] = [];
    let last: { readonly needs: unknown; readonly claim: unknown; readonly read: StartRead } | undefined;
    return (job) => {
      // A nested job changes the tree of its top job, so its facts are its own.
      if (typeof job.parent === "string" || roots.has(job.id)) {
        const facts = startFacts(room, job);
        return { top: facts.root === job.id, facts };
      }
      // Two jobs in a row often have the same objects, for example the jobs of a simulation.
      if (last !== undefined && last.needs === job.needs && last.claim === job.claim) return last.read;
      const read = (known[shapeOf(job)] ??= { top: true, facts: startFacts(room, job) });
      last = { needs: job.needs, claim: job.claim, read };
      return read;
    };
  };
}

/**
 * This function gives the facts of the start of the jobs of one group together, as one start. The root is the root of the first job.
 *
 * - The draw is the sum of the draws: the holds of the trees after the start less their holds before it.
 * - The claim is the sum of the claims of the trees that the start makes or changes. The jobs of a group run at the same
 *   time, so their peaks can come together.
 * - A resource is over when this sum is above its capacity. The tick does not start such a group.
 * - The start is safe when a safe order keeps each tree that it reached before the start, and it reaches each new tree.
 *   This result is the same as the result of the starts of the jobs one after another.
 */
export function groupStartFacts(room: Room, jobs: readonly Job[]): StartFacts {
  const after = roomOf(room.capacity, [...room.running, ...jobs]);
  const roots = new Set(jobs.map((job) => rootOf(after, job)));
  const claim: Record<string, number> = {};
  for (const tree of after.trees) if (roots.has(tree.root)) addTo(claim, tree.claim);
  const draw: Record<string, number> = {};
  for (const [key, value] of Object.entries(after.used)) {
    const more = value - (room.used[key] ?? 0);
    if (more > 0) draw[key] = more;
  }
  const short = Object.entries(draw).flatMap(([resource, amount]) => {
    const free = freeOf(room, resource);
    return amount <= free ? [] : [{ resource, amount, free }];
  });
  const over = Object.entries(claim).flatMap(([resource, amount]) => {
    const capacity = room.capacity[resource] ?? 0;
    return amount <= capacity ? [] : [{ resource, claim: amount, capacity }];
  });
  const before = new Set(room.trees.map((tree) => tree.root));
  const reached = after.finishable;
  const safe = [...room.finishable].every((id) => reached.has(id)) && [...roots].every((root) => before.has(root) || reached.has(root));
  const first = jobs[0];
  return { root: first === undefined ? "" : rootOf(room, first), draw, claim, short, over, safe };
}

/**
 * This function tells if a safe order keeps each tree that it reached before a start, and if it reaches a new tree.
 * A tree whose claim is its holds needs no more room: it can end first, so it keeps the safe order of the others.
 */
function safeAfter(room: Room, before: TreeRoom | undefined, tree: TreeRoom): boolean {
  if (before === undefined ? same(tree.holds, tree.claim) : same(before.holds, tree.holds) && same(before.claim, tree.claim)) return true;
  const trees = before === undefined ? [...room.trees, tree] : room.trees.map((each) => (each.root === tree.root ? tree : each));
  const reached = new Set(safeOrder(trees, room.capacity).order);
  return [...room.finishable].every((id) => reached.has(id)) && (before !== undefined || reached.has(tree.root));
}
