/**
 * The two ways to answer a read of changed inputs. A read gives the value volume of a plan, and its volume without the edges of each job of a list.
 *
 * - The way `shared` is one call of `simulateSpeedups`. The changed inputs take the first part of each run from the base run.
 * - The way `reference` is the answer of the release 0.2.1: one simulation of its own for each changed input, with the general tick.
 *   It does only the runs and the volumes, thus the gate compares the shared way with less work than a full simulation has.
 */
import { mean } from "@mark1russell7/rigor-statistics";
import { POLICIES, resolvePolicy } from "../src/index.ts";
import { simulateSpeedups, simulationSeeds, type SimulationInput } from "../src/simulate/index.ts";
import { SIMULATION_DAY_MS } from "../src/simulate/input.ts";
import { runOnce, runPlan, type RunOutcome } from "../test/reference-run.ts";
import { withoutEdges, type ReadLoad } from "./variant-loads.ts";

/** The names of the two ways. */
export const READ_WAYS = ["reference", "shared"] as const;

/** The name of a way to answer a read. */
export type ReadWay = (typeof READ_WAYS)[number];

/** This function gives the value volume of one reference run, in the order of the sum of the simulator. */
function volumeOf({ jobs, ships }: RunOutcome, worthDays: number): number {
  let area = 0;
  for (const job of jobs) {
    const ship = ships.get(job.id);
    if (ship === undefined) continue;
    const day = ship / SIMULATION_DAY_MS;
    if (day < worthDays) area += job.value * (worthDays - day);
  }
  return area;
}

/** This function gives the mean volume of an input over its seeds, with one reference run for each seed. */
function referenceVolume(input: SimulationInput): number {
  const plan = runPlan(input);
  const policy = resolvePolicy(input.policy, POLICIES);
  const worthDays = Math.min(input.worthDays ?? 30, input.horizonDays);
  return mean(simulationSeeds(input).map((seed) => volumeOf(runOnce(plan, seed, policy), worthDays)));
}

/**
 * This function gives the work of one read. A call gives the volume of the base, then the volume of each changed input in the order of the list.
 * The two ways give the same numbers.
 */
export function readWork(way: ReadWay, { input, jobs }: ReadLoad): () => number[] {
  const changed = jobs.map((job) => withoutEdges(input, job));
  if (way === "reference") return () => [input, ...changed].map(referenceVolume);
  const variants = jobs.map((label, index) => ({ label, speedups: changed[index]?.speedups ?? [] }));
  return () => {
    const { base, rows } = simulateSpeedups(input, variants);
    return [base.volume.estimate, ...rows.map((row) => row.volume.estimate)];
  };
}
