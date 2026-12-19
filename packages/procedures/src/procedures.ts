/**
 * The procedures of the scheduler engine: `scheduler.tick`, `scheduler.replay`, `scheduler.explain`, `scheduler.forward`,
 * `scheduler.picks`, `scheduler.plan`, `scheduler.compare` and `scheduler.state`.
 *
 * Each procedure uses the plain function of `@mark1russell7/scheduler` with the policies of that package. The engine stays pure:
 * a procedure has no effect, and the time comes from the input. The telemetry is in the wrapper only.
 */
import {
  comparePlans,
  explain,
  forwardRun,
  planPicks,
  recordTick,
  replay,
  stateAt,
  tick,
  type Explanation,
  type ForwardInput,
  type ForwardRun,
  type Plan,
  type PlanComparison,
  type PlanInput,
  type PlanState,
  type RecordedTick,
  type SchedulerState,
  type TickResult,
} from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import {
  compareInputSchema,
  compareOutputSchema,
  explainInputSchema,
  explainOutputSchema,
  forwardInputSchema,
  forwardOutputSchema,
  picksOutputSchema,
  planInputSchema,
  planSchema,
  replayInputSchema,
  stateInputSchema,
  stateOutputSchema,
  tickInputSchema,
  tickOutputSchema,
  type CompareInput,
  type ExplainInput,
  type ReplayInput,
  type StateInput,
  type TickInput,
} from "./schemas.ts";
import { observed, type Counts } from "./telemetry.ts";

/** This function gives the counts of a state for the telemetry. */
function stateCounts(state: SchedulerState): Counts {
  return { "scheduler.jobs.waiting": state.waiting.length, "scheduler.jobs.running": state.running.length };
}

/** The procedure `scheduler.tick`: the picks of one tick and the next state. */
export const schedulerTick: AnyProcedure = createProcedure()
  .path(["scheduler", "tick"])
  .input(tickInputSchema)
  .output(tickOutputSchema)
  .meta({ description: "Give the jobs that start in one tick of the scheduler, and the next state", output: "json", effects: PURE_EFFECTS })
  .handler(
    async (input: TickInput): Promise<TickResult> =>
      observed(
        { path: ["scheduler", "tick"], input: stateCounts(input.state), output: (result: TickResult) => ({ "scheduler.picks": result.picks.length }) },
        () => tick(input.state, input.policy, input.now),
      ),
  )
  .build();

/** The procedure `scheduler.replay`: the pick history of a list of events. */
export const schedulerReplay: AnyProcedure = createProcedure()
  .path(["scheduler", "replay"])
  .input(replayInputSchema)
  .output(tickOutputSchema)
  .meta({ description: "Replay a list of scheduler events, and give the pick history and the last state", output: "json", effects: PURE_EFFECTS })
  .handler(
    async (input: ReplayInput): Promise<TickResult> =>
      observed(
        {
          path: ["scheduler", "replay"],
          input: { ...stateCounts(input.state), "scheduler.events": input.events.length },
          output: (result: TickResult) => ({ "scheduler.picks": result.picks.length }),
        },
        () => replay(input.state, input.policy, input.events),
      ),
  )
  .build();

/** The procedure `scheduler.explain`: the reason of each wait, the graph of the waits and its cycles. */
export const schedulerExplain: AnyProcedure = createProcedure()
  .path(["scheduler", "explain"])
  .input(explainInputSchema)
  .output(explainOutputSchema)
  .meta({ description: "Give the reason why each job waits, the graph of the waits and its cycles", output: "json", effects: PURE_EFFECTS })
  .handler(
    async (input: ExplainInput): Promise<Explanation> =>
      observed(
        {
          path: ["scheduler", "explain"],
          input: stateCounts(input.state),
          output: (result: Explanation) => ({ "scheduler.cycles": result.cycles.length, "scheduler.jobs.stuck": result.stuck.length }),
        },
        () => explain(input.state, input.now, { policy: input.policy }),
      ),
  )
  .build();

/** The procedure `scheduler.forward`: a run of a policy on a clock to a horizon. */
export const schedulerForward: AnyProcedure = createProcedure()
  .path(["scheduler", "forward"])
  .input(forwardInputSchema)
  .output(forwardOutputSchema)
  .meta({ description: "Run a scheduler policy forward to a horizon, and give the planned start and end of each job", output: "json", effects: PURE_EFFECTS })
  .handler(
    async (input: ForwardInput): Promise<ForwardRun> =>
      observed(
        {
          path: ["scheduler", "forward"],
          input: stateCounts(input.state),
          output: (result: ForwardRun) => ({ "scheduler.picks": result.picks.length, "scheduler.jobs.unplanned": result.unplanned.length }),
        },
        () => forwardRun(input),
      ),
  )
  .build();

/** This function gives the count of the passed jobs of all records. */
function passedCount(records: RecordedTick["records"]): number {
  return records.reduce((sum, record) => sum + record.passed.length, 0);
}

/** The procedure `scheduler.picks`: the picks of one tick, the next state and the record of each pick. */
export const schedulerPicks: AnyProcedure = createProcedure()
  .path(["scheduler", "picks"])
  .input(tickInputSchema)
  .output(picksOutputSchema)
  .meta({ description: "Give the picks of one tick, and for each pick the rule that chose it and the jobs that it passed", output: "json", effects: PURE_EFFECTS })
  .handler(
    async (input: TickInput): Promise<RecordedTick> =>
      observed(
        {
          path: ["scheduler", "picks"],
          input: stateCounts(input.state),
          output: (result: RecordedTick) => ({ "scheduler.picks": result.picks.length, "scheduler.jobs.passed": passedCount(result.records) }),
        },
        () => recordTick(input.state, input.policy, input.now),
      ),
  )
  .build();

/** The procedure `scheduler.plan`: the plan of a policy to a horizon as pick records. */
export const schedulerPlan: AnyProcedure = createProcedure()
  .path(["scheduler", "plan"])
  .input(planInputSchema)
  .output(planSchema)
  .meta({ description: "Give the plan of the next hour as pick records, with the worker, the start and the end of each pick", output: "json", effects: PURE_EFFECTS })
  .handler(
    async (input: PlanInput): Promise<Plan> =>
      observed(
        {
          path: ["scheduler", "plan"],
          input: stateCounts(input.state),
          output: (result: Plan) => ({
            "scheduler.picks": result.picks.length,
            "scheduler.jobs.passed": passedCount(result.picks),
            "scheduler.jobs.unplanned": result.unplanned.length,
          }),
        },
        () => planPicks(input),
      ),
  )
  .build();

/** The procedure `scheduler.compare`: the change of each job between two plans. */
export const schedulerCompare: AnyProcedure = createProcedure()
  .path(["scheduler", "compare"])
  .input(compareInputSchema)
  .output(compareOutputSchema)
  .meta({ description: "Compare two plans, and give the change of each job: earlier, later, on another worker, added or dropped", output: "json", effects: PURE_EFFECTS })
  .handler(
    async (input: CompareInput): Promise<PlanComparison> =>
      observed(
        {
          path: ["scheduler", "compare"],
          input: { "scheduler.picks.base": input.base.picks.length, "scheduler.picks.other": input.other.picks.length },
          output: (result: PlanComparison) => ({ "scheduler.changes": result.changes.length - result.counts.same }),
        },
        () => comparePlans(input.base, input.other),
      ),
  )
  .build();

/** The procedure `scheduler.state`: the place of each job of a plan at a time. */
export const schedulerState: AnyProcedure = createProcedure()
  .path(["scheduler", "state"])
  .input(stateInputSchema)
  .output(stateOutputSchema)
  .meta({ description: "Give the place of each job of a plan at a time: in the backlog, in its queue, on its worker or done", output: "json", effects: PURE_EFFECTS })
  .handler(
    async (input: StateInput): Promise<PlanState> =>
      observed(
        {
          path: ["scheduler", "state"],
          input: { "scheduler.picks": input.plan.picks.length, "scheduler.jobs.unplanned": input.plan.unplanned.length },
          output: ({ counts }: PlanState) => ({
            "scheduler.jobs.backlog": counts.backlog,
            "scheduler.jobs.queued": counts.queue,
            "scheduler.jobs.working": counts.worker,
            "scheduler.jobs.done": counts.done,
          }),
        },
        () => stateAt(input.plan, input.at),
      ),
  )
  .build();

/** The procedures of the package. */
export const schedulerProcedures: readonly AnyProcedure[] = [
  schedulerTick,
  schedulerReplay,
  schedulerExplain,
  schedulerForward,
  schedulerPicks,
  schedulerPlan,
  schedulerCompare,
  schedulerState,
];
