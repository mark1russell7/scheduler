/**
 * The index of the open jobs of a run. A job is open when each of its dependencies shipped at the time of the clock.
 * The index changes only at a ship, a new job and a start. Thus no clock step reads the dependencies of the whole backlog.
 */
import type { Job } from "../model.ts";

/** One waiting job of the index. */
interface Entry {
  readonly job: Job;
  /** The place of the job in the order of the state. A new job has the last place. */
  readonly place: number;
  /** The count of the dependencies that did not ship yet. */
  wait: number;
  /** The later of the `since` of the job and the ships of its dependencies. */
  since: number;
}

/** The open jobs at one time, in the order of the state. */
export interface OpenJobs {
  /** The jobs, as the index got them. */
  readonly jobs: readonly Job[];
  /** The same jobs. The `since` of each job is not before its last ship. */
  readonly open: readonly Job[];
}

/** The index of the open jobs of one run. The clock of the run does not go back. */
export class OpenIndex {
  readonly #dependents = new Map<string, Entry[]>();
  #ships: { readonly key: string; readonly at: number }[] = [];
  /** The places of the open jobs. A place goes up from one open job to the next one. */
  readonly #places: number[] = [];
  // Each change makes a new list, because a tick can hold the old one.
  #open: OpenJobs = { jobs: [], open: [] };
  #next = 0;
  #waiting = 0;

  /** The count of the jobs that wait: the open jobs and the jobs with a dependency that did not ship. */
  get waiting(): number {
    return this.#waiting;
  }

  /** This function adds jobs at the end of the order of the state. Each dependency of a job ships after this call, or not at all. */
  add(jobs: readonly Job[]): void {
    const open: Job[] = [];
    for (const job of jobs) {
      const deps = new Set(job.deps);
      const entry: Entry = { job, place: this.#next++, wait: deps.size, since: job.since };
      for (const dep of deps) {
        const list = this.#dependents.get(dep);
        if (list === undefined) this.#dependents.set(dep, [entry]);
        else list.push(entry);
      }
      if (entry.wait > 0) continue;
      open.push(job);
      this.#places.push(entry.place);
    }
    this.#waiting += jobs.length;
    if (open.length > 0) this.#open = { jobs: [...this.#open.jobs, ...open], open: [...this.#open.open, ...open] };
  }

  /** This function records that the dependency `key` ships at the time `at`. The time can be after the clock. */
  ship(key: string, at: number): void {
    if (this.#dependents.has(key)) this.#ships.push({ key, at });
  }

  /** This function removes an open job that starts. */
  start(id: string): void {
    const at = this.#open.jobs.findIndex((job) => job.id === id);
    if (at < 0) return;
    this.#places.splice(at, 1);
    this.#waiting -= 1;
    this.#open = { jobs: this.#open.jobs.toSpliced(at, 1), open: this.#open.open.toSpliced(at, 1) };
  }

  /** This function gives the open jobs at `now`. */
  at(now: number): OpenJobs {
    if (this.#ships.some((ship) => ship.at <= now)) {
      const due = this.#ships.filter((ship) => ship.at <= now);
      this.#ships = this.#ships.filter((ship) => ship.at > now);
      for (const { key, at } of due) {
        for (const entry of this.#dependents.get(key) ?? []) {
          entry.wait -= 1;
          entry.since = Math.max(entry.since, at);
          if (entry.wait === 0) this.#insert(entry);
        }
      }
    }
    return this.#open;
  }

  /** This function puts an open job at its place. A binary search finds the place. */
  #insert({ job, place, since }: Entry): void {
    let low = 0;
    let high = this.#places.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((this.#places[middle] as number) < place) low = middle + 1;
      else high = middle;
    }
    this.#places.splice(low, 0, place);
    this.#open = { jobs: this.#open.jobs.toSpliced(low, 0, job), open: this.#open.open.toSpliced(low, 0, since === job.since ? job : { ...job, since }) };
  }
}
