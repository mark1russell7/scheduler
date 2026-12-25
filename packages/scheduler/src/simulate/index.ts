/**
 * The simulator of the scheduler: a seeded Monte Carlo of a policy over the dependency graph of the jobs.
 * It gives the value curve with bands, its velocity and its acceleration. It also gives the finish dates of the groups,
 * the critical index and the worth of each job, and a record of the runs. A compare runs the same seeds for each policy.
 * Each function is pure.
 */
export { SIMULATION_DAY_MS, SIMULATION_MAX_RUNS, SIMULATION_WORKERS, fitSizeLaws, simulationProblems } from "./input.ts";
export type { ArrivalStream, FittedSizeLaw, ReviewStage, SimulationInput, SimulationJob, SizeFit, SizeLaw, SizeRecord, Speedup, SpeedupTarget, WorkerStep } from "./input.ts";
export { SIMULATION_SCHEMA, compareSimulations, costOfDelayScores, replaySimulation, simulate, simulateSpeedups, simulationSeeds, valuePerSizeScores, withPriorities, worthScores } from "./simulate.ts";
export type { Band, ComparedPolicy, ComparisonRow, GroupFinish, JobWorth, MeanInterval, Replay, RunRecord, Simulation, SimulationRecord, SpeedupComparison, SpeedupRow, SpeedupVariant, ValueCurve } from "./simulate.ts";
