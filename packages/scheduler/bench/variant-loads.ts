/**
 * The loads of the bench of the changed inputs. One read asks for the value volume of a plan. For each job of a list, it
 * also asks for the volume of the plan without the speedup edges of the job. Thus a read of 12 jobs is 13 simulations.
 *
 * - `readLoad` has the size of a read of a live queue: 445 jobs, a horizon of 30 days, 30 runs and 12 jobs with speedup edges.
 * - The count of the jobs is a parameter, for the growth law. The workers do not grow with it, so the work of a run does not grow.
 *   A run with a longer backlog then costs more only when a pick reads more of the backlog.
 */
import { random } from "@mark1russell7/rigor-generators";
import type { SimulationInput, SimulationJob, Speedup } from "../src/simulate/index.ts";
import { LOAD_SEED } from "./tick-loads.ts";

/** The size of the read: its jobs, its runs, its horizon in days and its jobs with speedup edges. */
export const READ_JOBS = 445;
export const READ_RUNS = 30;
export const READ_DAYS = 30;
export const READ_VARIANTS = 12;

/** The workers of the read. */
const WORKERS = 12;

/** The groups of the jobs, and the targets of the speedup edges. */
const GROUPS = ["g0", "g1", "g2", "g3", "g4", "g5"];
const QUEUES = ["a", "b", "c", "d", "e"].map((id, k) => ({ id, share: 1 + (k % 3) }));

/** The input of a read, and the jobs whose speedup edges the read takes away, one job at a time. */
export interface ReadLoad {
  readonly input: SimulationInput;
  readonly jobs: readonly string[];
}

/** The parts of a read that a bench or a test changes. */
export interface ReadLoadOptions {
  readonly jobs?: number | undefined;
  readonly runs?: number | undefined;
  readonly variants?: number | undefined;
  readonly policy?: string | undefined;
  readonly seed?: number | undefined;
}

/** This function gives the seeded input of a read. The same options give the same input. */
export function readLoad({ jobs: count = READ_JOBS, runs = READ_RUNS, variants = READ_VARIANTS, policy = "strict-priority", seed = LOAD_SEED }: ReadLoadOptions = {}): ReadLoad {
  const r = random(seed).fork("changed inputs");
  const jobs = Array.from({ length: count }, (_, k): SimulationJob => ({
    id: `job/${k}`,
    size: r.pick(["XS", "S", "M", "L"]),
    queue: r.pick(QUEUES).id,
    group: r.pick(GROUPS),
    priority: r.int(0, 4),
    value: r.int(0, 9),
    since: -r.int(0, 20),
    ...(k > 0 && r.chance(0.25) ? { deps: [...new Set([`job/${r.int(0, k - 1)}`, `job/${r.int(0, k - 1)}`])] } : {}),
  }));
  const step = Math.max(1, Math.floor(count / variants));
  const sources = jobs.filter((_, k) => k % step === 0).slice(0, variants).map((job) => job.id);
  const speedups = sources.flatMap((job): Speedup[] => {
    const edges: Speedup[] = [{ job, factor: r.pick([1.05, 1.1, 1.25]), target: { kind: "group", group: r.pick(GROUPS) } }];
    if (r.chance(0.5)) edges.push({ job, factor: 1.1, target: { kind: "workers" } });
    if (r.chance(0.3)) edges.push({ job, factor: 1.2, target: { kind: "queue", queue: r.pick(QUEUES).id } });
    return edges;
  });
  return {
    jobs: sources,
    input: {
      jobs,
      sizes: { XS: { median: 0.1, spread: 0.8 }, S: { median: 0.3, spread: 0.9 }, M: { median: 0.8, spread: 0.9 }, L: { median: 2, spread: 0.8 } },
      tree: { queues: QUEUES, spill: "a" },
      workers: WORKERS,
      speedups,
      horizonDays: READ_DAYS,
      policy: { kind: policy },
      runs,
      seed,
      worthOf: [],
    },
  };
}

/** This function gives the input of a read without the speedup edges of one job. */
export function withoutEdges(input: SimulationInput, job: string): SimulationInput {
  return { ...input, speedups: (input.speedups ?? []).filter((edge) => edge.job !== job) };
}
