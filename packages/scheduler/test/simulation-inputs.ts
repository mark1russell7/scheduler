/**
 * Seeded inputs of the simulator for its property tests and its golden record. One seed gives one small input.
 * The inputs have each feature that a run reads: dependencies, reviews, streams, steps of the workers, trees and speedup edges.
 */
import { random, type Random } from "@mark1russell7/rigor-generators";
import type { PolicySpec, QueueTree } from "../src/index.ts";
import type { SimulationInput, SimulationJob, Speedup } from "../src/simulate/index.ts";

const QUEUES = ["q0", "q1", "q2", "q3"];
const GROUPS = ["g0", "g1", "g2"];
const SIZES = ["S", "M", "L"];

/** The policies of the inputs. Each policy that reads another part of the view is in the list. */
export const INPUT_POLICIES: readonly PolicySpec[] = [
  { kind: "multiqueue" },
  { kind: "strict-priority", params: { agingMs: 172_800_000 } },
  { kind: "fifo" },
  { kind: "shortest-job" },
  { kind: "shortest-job", params: { estimate: "quantile", p: 0.8 } },
  { kind: "shortest-remaining" },
  { kind: "earliest-deadline" },
  { kind: "fair-share" },
  { kind: "stride" },
  { kind: "lottery" },
  { kind: "drf" },
  { kind: "backfill" },
  { kind: "conservative-backfill" },
  { kind: "priority-order" },
  { kind: "lease-queue" },
];

/** The most dependencies of one job. */
const DEPS = 3;

/** This function gives some speedup edges between the jobs of a list. Each target is a queue or a group of a job, the workers or the review. */
export function speedupEdges(r: Random, jobs: readonly SimulationJob[], count: number): Speedup[] {
  if (jobs.length === 0) return [];
  return Array.from({ length: count }, (): Speedup => {
    const { queue = "work", group } = r.pick(jobs);
    const kind = r.pick(["workers", "queue", "group", "review"] as const);
    const target: Speedup["target"] = kind === "queue" ? { kind, queue } : kind !== "group" ? { kind } : group === undefined ? { kind: "workers" } : { kind, group };
    return { job: r.pick(jobs).id, factor: r.pick([0.5, 1, 1.25, 2, 3]), target };
  });
}

/** This function gives the jobs of an input. The dependencies of a job are earlier jobs, so the list has no cycle. */
function jobsOf(r: Random): SimulationJob[] {
  const count = r.int(0, 18);
  // Fixed sizes on a grid make many ends and ships at the same time. Laws make none.
  const grid = r.chance(0.5);
  return Array.from({ length: count }, (_, k): SimulationJob => ({
    id: `job ${k}`,
    size: grid ? r.pick([0, 0.5, 1, 2]) : r.pick(SIZES),
    ...(r.chance(0.8) ? { value: r.int(0, 9) } : {}),
    ...(r.chance(0.8) ? { queue: r.pick(QUEUES) } : { queue: "q0" }),
    ...(r.chance(0.7) ? { group: r.pick(GROUPS) } : {}),
    ...(r.chance(0.7) ? { priority: r.int(0, 3) } : {}),
    ...(r.chance(0.3) ? { deadline: r.int(1, 20) } : {}),
    ...(r.chance(0.5) ? { since: -r.int(0, 6) } : {}),
    ...(k > 0 && r.chance(0.4) ? { deps: [...new Set(Array.from({ length: r.int(1, DEPS) }, () => `job ${r.int(0, k - 1)}`))] } : {}),
  }));
}

/** This function gives the input of a seed. The policy is an input of its own, or a draw from the seed. */
export function simulationInput(seed: number, policy?: PolicySpec): SimulationInput {
  const r = random(seed).fork("simulation input");
  const jobs = jobsOf(r);
  const names = [...QUEUES];
  const tree: QueueTree = r.chance(0.5)
    ? { queues: names.map((id, k) => ({ id, share: 1 + k })), spill: null }
    : { queues: [{ id: "top", share: 2, queues: names.slice(0, 2).map((id) => ({ id, share: 1 })) }, { id: "rest", share: 1, queues: names.slice(2).map((id) => ({ id, share: 3 })) }], spill: null };
  const law = (median: number) => ({ median, spread: r.pick([0, 0.4, 1]) });
  const streams = r.chance(0.4) ? [{ id: "new", rate: r.pick([0.4, 1, 2.5]), size: r.pick([0.5, "S"]), value: 1, queue: "q1", group: "g1", priority: 1 }] : [];
  return {
    jobs,
    sizes: { S: law(0.3), M: law(1), L: law(3) },
    workers: r.chance(0.6) ? r.int(1, 4) : [{ day: 0, count: r.int(0, 3) }, { day: 2, count: r.int(0, 4) }, { day: 5, count: r.int(1, 2) }],
    horizonDays: r.pick([4, 9.5, 15]),
    policy: policy ?? r.pick(INPUT_POLICIES),
    runs: 2,
    seed,
    tree,
    speedups: speedupEdges(r, jobs, r.int(0, 4)),
    ...(r.chance(0.5) ? { review: { delay: law(0.5), fixChance: r.pick([0, 0.4, 1]), fixDelay: law(0.2) } } : {}),
    ...(streams.length === 0 ? {} : { arrivals: streams }),
    worthDays: 12,
    worthOf: jobs.filter(() => r.chance(0.4)).map((job) => job.id),
    window: 3,
  };
}
