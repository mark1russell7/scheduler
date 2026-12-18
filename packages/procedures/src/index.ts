/**
 * The scheduler engine as procedures: the tick, the replay, the explain query and the forward run. Each call has a span,
 * metrics and a log record. The import registers nothing: a host gives `schedulerModule` to its registry.
 */
export { registerSchedulerProcedures, schedulerModule } from "./module.ts";
export { schedulerExplain, schedulerForward, schedulerProcedures, schedulerReplay, schedulerTick } from "./procedures.ts";
export type { ExplainInput, ReplayInput, TickInput } from "./schemas.ts";
export { PROCEDURE_ATTRIBUTE, SCHEDULER_METRICS, SCHEDULER_SCOPE } from "./telemetry.ts";
