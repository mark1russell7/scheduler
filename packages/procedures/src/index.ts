/**
 * The scheduler engine as procedures: the tick, the replay, the explain query, the forward run, the pick records and the plan.
 * The last procedure gives the state of a plan at a time.
 * Each call has a span, metrics and a log record. The import registers nothing: a host gives `schedulerModule` to its registry.
 */
export { registerSchedulerProcedures, schedulerModule } from "./module.ts";
export { schedulerCompare, schedulerExplain, schedulerForward, schedulerPicks, schedulerPlan, schedulerProcedures, schedulerReplay, schedulerState, schedulerTick } from "./procedures.ts";
export type { CompareInput, ExplainInput, ReplayInput, StateInput, TickInput } from "./schemas.ts";
export { PROCEDURE_ATTRIBUTE, SCHEDULER_METRICS, SCHEDULER_SCOPE } from "./telemetry.ts";
