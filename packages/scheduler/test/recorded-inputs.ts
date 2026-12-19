/**
 * The two recorded inputs of the replay table. Their ids are neutral.
 *
 * - `LEASES` is a recorded hour of memory leases on one computer, from the public test data of `mark1russell7/headroom`.
 * - `PLAN` is the recorded plan of a real queue of work, from the golden record of the forward run.
 */
import { readFileSync } from "node:fs";
import type { ForwardInput, Job } from "../src/index.ts";

/** An input of the replay table. The table gives the policy. */
export type TableInput = Omit<ForwardInput, "policy">;

/** The file of the recorded leases. Each time is in seconds from the start, and each amount is in MB. */
interface LeaseHistory {
  readonly schema: "lease-history/1";
  readonly start: string;
  readonly windowSeconds: number;
  /** The memory that the computer keeps free. */
  readonly reserveMb: number;
  /** The free memory at the start. */
  readonly availableMb: number;
  /** The leases that ran at the start. An end of `null` is after the window. */
  readonly running: readonly (readonly [id: string, mb: number, usedMb: number, start: number, end: number | null])[];
  /** The requests of the window. The priority 0 comes first. The run is the real run of the lease. */
  readonly leases: readonly (readonly [id: string, mb: number, priority: number, requested: number, run: number])[];
}

/** This function reads a JSON file of the test data. */
function read(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), "utf8"));
}

/**
 * The recorded hour of leases. The model has these limits:
 *
 * - The capacity is constant: the free memory at the start less the reserve, plus the memory that the running leases use.
 *   Each running lease holds its full amount, as in the record, so most of the capacity is not free at the start.
 * - Each lease comes at its recorded request. It depends on an `outside` job that ends at that time.
 * - The size of a lease is its real run, so a policy that reads the sizes knows them exactly.
 * - The inner leases are not in the data, because they use the room of their outer lease. A lease with no grant is not in the data.
 */
export const LEASES: TableInput = ((): TableInput => {
  const history = read("lease-history.json") as LeaseHistory;
  const start = Date.parse(history.start);
  const at = (second: number): number => start + second * 1000;
  const horizonMs = history.windowSeconds * 1000;
  const lease = (id: string, mb: number, size: number, since: number, priority: number, deps: readonly string[]): Job => ({
    id,
    queue: id.split("-")[0] ?? "",
    size,
    needs: { memory: mb },
    deps,
    priority,
    affinity: null,
    since,
  });
  const waiting = history.leases.map(([id, mb, priority, requested, run]) => lease(id, mb, run * 1000, at(requested), priority, [`request/${id}`]));
  const running = history.running.map(([id, mb, , from, end]) => ({ job: lease(id, mb, at(end ?? history.windowSeconds) - at(from), at(from), 0, []), start: at(from) }));
  const capacity = history.availableMb - history.reserveMb + history.running.reduce((sum, [, , usedMb]) => sum + usedMb, 0);
  const queues = [...new Set([...running.map((run) => run.job.queue), ...waiting.map((job) => job.queue)])].map((id) => ({ id, share: 1 }));
  return {
    state: { resources: [{ id: "memory", capacity }], tree: { queues, spill: null }, waiting, running, ended: [], warm: [], seed: 0, ticks: 0 },
    start,
    horizonMs,
    ends: Object.fromEntries(history.running.map(([id, , , , end]) => [id, at(end ?? history.windowSeconds)])),
    outside: Object.fromEntries(history.leases.map(([id, , , requested]) => [`request/${id}`, at(requested)])),
  };
})();

/** The recorded plan of a real queue of work. Its policy is not in the input, because the table gives the policy of each row. */
export const PLAN: TableInput = ((): TableInput => {
  const { policy: _, ...input } = (read("forward-golden.json") as { readonly focus: { readonly input: ForwardInput } }).focus.input;
  return input;
})();
