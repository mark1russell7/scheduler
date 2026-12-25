/**
 * The index of the open jobs of a run. A job is open when each of its dependencies shipped at the time of the clock.
 * The index changes only at a ship, a new job and a start. Thus no clock step reads the dependencies of the whole backlog.
 * A copy of an index costs one copy of its lists, so a run that shares its first part with another run starts from a copy.
 */
import type { Job } from "../model.ts";

/** The open jobs at one time, in the order of the state. */
export interface OpenJobs {
  /** The jobs. The `since` of each job is not before its last ship. */
  readonly open: readonly Job[];
  /** The place of each open job in the order in which the index got the jobs. A place goes up from one open job to the next one. */
  readonly places: readonly number[];
}

/** The index of the open jobs of one run. The clock of the run does not go back. */
export class OpenIndex {
  /** The jobs, by place. */
  readonly #jobs: Job[];
  /** The count of the dependencies of each job that did not ship yet, by place. */
  readonly #wait: number[];
  /** The later of the `since` of each job and the ships of its dependencies, by place. */
  readonly #since: number[];
  /** The places of the jobs that depend on each key. The copies of an index share the map until one of them adds a dependent job. */
  #dependents: Map<string, readonly number[]>;
  #shared: boolean;
  #ships: readonly { readonly key: string; readonly at: number }[];
  // Each change makes a new list, because a policy or a copy can hold the old one.
  #open: OpenJobs;
  #waiting: number;

  /** This constructor makes an empty index, or a copy of the index `from`. A change of the copy does not change `from`. */
  constructor(from?: OpenIndex) {
    this.#jobs = from === undefined ? [] : from.#jobs.slice();
    this.#wait = from === undefined ? [] : from.#wait.slice();
    this.#since = from === undefined ? [] : from.#since.slice();
    this.#dependents = from === undefined ? new Map<string, readonly number[]>() : from.#dependents;
    this.#shared = from !== undefined;
    if (from !== undefined) from.#shared = true;
    this.#ships = from === undefined ? [] : from.#ships;
    this.#open = from === undefined ? { open: [], places: [] } : from.#open;
    this.#waiting = from === undefined ? 0 : from.#waiting;
  }

  /** The count of the jobs that wait: the open jobs and the jobs with a dependency that did not ship. */
  get waiting(): number {
    return this.#waiting;
  }

  /** This function adds jobs at the end of the order of the state. Each dependency of a job ships after this call, or not at all. */
  add(jobs: readonly Job[]): void {
    const open: Job[] = [];
    const places: number[] = [];
    const dependents = new Map<string, number[]>();
    for (const job of jobs) {
      const place = this.#jobs.length;
      const deps = new Set(job.deps);
      this.#jobs.push(job);
      this.#wait.push(deps.size);
      this.#since.push(job.since);
      for (const dep of deps) {
        const list = dependents.get(dep);
        if (list === undefined) dependents.set(dep, [place]);
        else list.push(place);
      }
      if (deps.size > 0) continue;
      open.push(job);
      places.push(place);
    }
    if (dependents.size > 0) {
      if (this.#shared) this.#dependents = new Map(this.#dependents);
      this.#shared = false;
      for (const [dep, list] of dependents) this.#dependents.set(dep, [...(this.#dependents.get(dep) ?? []), ...list]);
    }
    this.#waiting += jobs.length;
    if (open.length > 0) this.#open = { open: [...this.#open.open, ...open], places: [...this.#open.places, ...places] };
  }

  /** This function tells if a job of the index depends on the key `key`. */
  opens(key: string): boolean {
    return this.#dependents.has(key);
  }

  /** This function records that the dependency `key` ships at the time `at`. The time can be after the clock. */
  ship(key: string, at: number): void {
    if (this.opens(key)) this.#ships = [...this.#ships, { key, at }];
  }

  /** This function removes the open job of a place, because it starts. A place with no open job changes nothing. */
  start(place: number): void {
    const { open, places } = this.#open;
    const at = this.#positionOf(place);
    if (places[at] !== place) return;
    this.#waiting -= 1;
    this.#open = { open: open.toSpliced(at, 1), places: places.toSpliced(at, 1) };
  }

  /** This function gives the open job of a place at the time of the last call of `at`, or `undefined` when the job is not open. */
  openAt(place: number): Job | undefined {
    const at = this.#positionOf(place);
    return this.#open.places[at] === place ? this.#open.open[at] : undefined;
  }

  /** This function gives the open jobs at `now`. */
  at(now: number): OpenJobs {
    if (this.#ships.some((ship) => ship.at <= now)) {
      const due = this.#ships.filter((ship) => ship.at <= now);
      this.#ships = this.#ships.filter((ship) => ship.at > now);
      for (const { key, at } of due) {
        for (const place of this.#dependents.get(key) ?? []) {
          const wait = (this.#wait[place] as number) - 1;
          this.#wait[place] = wait;
          this.#since[place] = Math.max(this.#since[place] as number, at);
          if (wait === 0) this.#insert(place);
        }
      }
    }
    return this.#open;
  }

  /** This function gives the position of the first open job whose place is not below `place`. A binary search finds it. */
  #positionOf(place: number): number {
    const places = this.#open.places;
    let low = 0;
    let high = places.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((places[middle] as number) < place) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** This function puts a job that is now open at its place. */
  #insert(place: number): void {
    const at = this.#positionOf(place);
    const job = this.#jobs[place] as Job;
    const since = this.#since[place] as number;
    this.#open = { open: this.#open.open.toSpliced(at, 0, since === job.since ? job : { ...job, since }), places: this.#open.places.toSpliced(at, 0, place) };
  }
}
