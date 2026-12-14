/**
 * The procedures of the scheduler engine: `scheduler.tick`, `scheduler.replay`, `scheduler.explain` and `scheduler.forward`.
 *
 * Each procedure uses the plain function of `@mark1russell7/scheduler` with the policies of that package. The engine stays pure:
 * a procedure has no effect, and the time comes from the input. The telemetry is in the wrapper only.
 */
import { explain, forwardRun, replay, tick, type Explanation, type ForwardInput, type ForwardRun, type SchedulerState, type TickResult } from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import {
  explainInputSchema,
  explainOutputSchema,
  forwardInputSchema,
  forwardOutputSchema,
  replayInputSchema,
  tickInputSchema,
  tickOutputSchema,
  type ExplainInput,
  type ReplayInput,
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

/** The procedures of the package. */
export const schedulerProcedures: readonly AnyProcedure[] = [schedulerTick, schedulerReplay, schedulerExplain, schedulerForward];
