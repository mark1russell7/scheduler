/**
 * The topology policy space and its cost model. The space holds the ways to put work items into model sessions.
 * The model gives the cost of each item in each unit and the limits of the workers. A seeded simulator runs each topology on the same items.
 *
 * - The weights of the tokens are an input, so one model gives the cost in price units and in meter tokens.
 * - Each function is pure.
 */
export {
  TOPOLOGY_AXES,
  TOPOLOGY_AXIS_NAMES,
  TOPOLOGY_CONSTRAINTS,
  TOPOLOGY_PRESETS,
  TOPOLOGY_SPACE,
  TOPOLOGY_SPACE_NAME,
  topologyConfig,
  topologyOf,
  topologyPreset,
  topologyProblems,
} from "./space.ts";
export type { ContextPolicy, TopologyAxis, TopologyPoint, TopologyPreset, WorkerKind } from "./space.ts";
export { COST_PARTS, NO_COST, addCosts, callCost, checkWeights, compactionCycle, costParts, episodeCalls, episodeCost, scaleCost } from "./episode.ts";
export type { CompactionCycle, ContextCap, CostParts, EpisodeCost, EpisodeStart, GrowthTerms, TokenWeights } from "./episode.ts";
export { clearCost, contextChoice, continueCost, continueFromCost, forkCost, freshClosedForm, freshCost, freshDelta, keepWarmCall, resumeCost } from "./policies.ts";
export type { ColdCalls, ContextChoice, ContextChoiceOptions, ContextTerms, FreshClosedForm, WorkerTerms } from "./policies.ts";
export { countPairMergeUps, mergeUps, pairCost, pairMergeUpsPerHour, prCiDollars, sessionConcurrency } from "./coordination.ts";
export type { CiRunTerms, MergeLaw, MergeUpCost, PrLoad } from "./coordination.ts";
export { LIMIT_NAMES, ciSpend, ciWorkers, memoryWorkers, poolWorkers, startsWorkers, workerLimits } from "./limits.ts";
export type { CiBudget, LimitName, LimitTerms, MemoryTerms, PoolTerms, StartTerms, WorkerLimits } from "./limits.ts";
export { TOPOLOGY_MAX_RUNS, TOPOLOGY_SCHEMA, checkTopologyRecord, simulateTopologies, topologyInputProblems } from "./simulate.ts";
export type {
  ClassTerms,
  CoordinationTerms,
  HeadlessTerms,
  ParentTerms,
  SpeedTerms,
  TopologyInput,
  TopologyItem,
  TopologyRecord,
  TopologyRecordCheck,
  TopologyBand,
  TopologyRow,
  TopologySimulation,
  UnitCost,
} from "./simulate.ts";
