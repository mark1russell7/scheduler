/**
 * The scheduler engine as procedures: the tick, the replay, the explain query, the forward run, the pick records and the plan.
 * One procedure gives the state of a plan at a time, and one gives the replay table of a list of policies.
 * One procedure gives the machine of a job in a pool of machines.
 * One procedure reads the policy block of a scenario. Three procedures give the context plan of a job, the affinity term of a pick
 * and the parent sessions of a group of jobs.
 * One procedure runs the topologies of the policy space on the same items, and one gives the context policy of one item.
 * One procedure gives the count of units that lets an account with a meter last its window.
 * Two procedures give the pool of the weekly limits of many accounts, and one gives the value curve of a plan.
 * One procedure gives the picks of the flat multiqueue, each one with the rule that gave it.
 * One procedure gives the picks of the flat multiqueue at the times of a real pick history.
 * One procedure gives the worth of each item over a graph of impacts.
 * Four procedures give the simulator: one simulation, a compare of policies, the replay of a record and the fit of the size laws.
 * Two procedures run policies on a seeded stream of jobs that share a machine.
 * One procedure removes the ended records that no later tick reads.
 * One procedure checks the policy of each level of a computer, and one gives the steps that let a share grow.
 * Each call has a span, metrics and a log record. The import registers nothing: a host gives `schedulerModule` to its registry.
 */
export { registerSchedulerProcedures, schedulerModule } from "./module.ts";
export { schedulerCompare, schedulerContextChoice, schedulerExplain, schedulerForward, schedulerPicks, schedulerPlace, schedulerPlan, schedulerProcedures, schedulerReplay, schedulerScenarioPolicy, schedulerState, schedulerTable, schedulerTick, schedulerTopology } from "./procedures.ts";
export {
  affinityInputSchema,
  affinityOutputSchema,
  contextPlanInputSchema,
  contextPlanOutputSchema,
  contextProcedures,
  parentsInputSchema,
  parentsOutputSchema,
  schedulerAffinity,
  schedulerContextPlan,
  schedulerParents,
} from "./context.ts";
export type { AffinityInput, ParentsInput } from "./context.ts";
export { levelCheckOutputSchema, levelReorgInputSchema, levelReorgOutputSchema, levelTreeSchema, schedulerLevelCheck, schedulerLevelReorg } from "./levels.ts";
export type { LevelCheck, LevelReorgInput } from "./levels.ts";
export { loadCompareInputSchema, loadCompareOutputSchema, loadInputSchema, loadOutputSchema, schedulerLoad, schedulerLoadCompare } from "./load.ts";
export type { LoadCompareInput, LoadCompareResult } from "./load.ts";
export { multiqueueReplayInputSchema, multiqueueReplayOutputSchema, schedulerMultiqueueReplay } from "./multiqueue-replay.ts";
export { multiqueueInputSchema, multiqueueOutputSchema, schedulerMultiqueue } from "./multiqueue.ts";
export type { MultiqueueCallInput, MultiqueuePicks } from "./multiqueue.ts";
export { paceInputSchema, paceOutputSchema, schedulerPace } from "./pace.ts";
export { planValueInputSchema, planValueOutputSchema, schedulerPlanValue } from "./plan-value.ts";
export { poolAccountsInputSchema, poolAccountsOutputSchema, poolInputSchema, poolOutputSchema, schedulerPool, schedulerPoolAccounts } from "./pool.ts";
export type { PoolAccounts, PoolAccountsInput, PoolInput } from "./pool.ts";
export { pruneInputSchema, pruneOutputSchema, schedulerPrune } from "./prune.ts";
export { scenarioRunInputSchema, scenarioRunOutputSchema, schedulerScenarioRun } from "./scenario-run.ts";
export type { ScenarioRunInput } from "./scenario-run.ts";
export type { CompareInput, ContextChoiceInput, ExplainInput, ReplayInput, ScenarioPolicyInput, StateInput, TableInput, TickInput } from "./schemas.ts";
export { scenarioScoresInputSchema, scenarioScoresOutputSchema, schedulerScenarioScores } from "./scenario-scores.ts";
export type { ScenarioScoresInput, ScenarioScoresResult } from "./scenario-scores.ts";
export {
  schedulerSimulate,
  schedulerSimulateCompare,
  schedulerSimulateReplay,
  schedulerSimulateSpeedups,
  schedulerSizeFit,
  simulateCompareInputSchema,
  simulateCompareOutputSchema,
  simulateInputSchema,
  simulateOutputSchema,
  simulateProcedures,
  simulateReplayInputSchema,
  simulateReplayOutputSchema,
  simulateSpeedupsInputSchema,
  simulateSpeedupsOutputSchema,
  sizeFitInputSchema,
  sizeFitOutputSchema,
} from "./simulate.ts";
export type { SimulateCompareInput, SimulateCompareResult, SimulateReplayInput, SimulateSpeedupsInput, SizeFitInput } from "./simulate.ts";
export { schedulerSlope, slopeInputSchema, slopeOutputSchema } from "./slope.ts";
export type { SlopeInput, SlopeOutput } from "./slope.ts";
export { schedulerWorth, worthInputSchema, worthOutputSchema } from "./worth.ts";
export type { WorthCallInput, WorthCallResult, WorthDetail } from "./worth.ts";
export { OTHER_POLICY, POLICY_ATTRIBUTE, PROCEDURE_ATTRIBUTE, SCHEDULER_METRICS, SCHEDULER_SCOPE, policyId } from "./telemetry.ts";
