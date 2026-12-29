/**
 * The procedures of the scheduler engine: `scheduler.tick`, `scheduler.replay`, `scheduler.explain`, `scheduler.forward`,
 * `scheduler.picks`, `scheduler.plan`, `scheduler.compare`, `scheduler.state`, `scheduler.place`, `scheduler.table`,
 * `scheduler.scenarioPolicy`, `scheduler.topology` and `scheduler.contextChoice`.
 * The procedures of the context plan are in `context.ts`, and `scheduler.pace` is in `pace.ts`.
 * `scheduler.pool` and `scheduler.poolAccounts` are in `pool.ts`, and `scheduler.planValue` is in `plan-value.ts`. `scheduler.slope` is in `slope.ts`.
 * `scheduler.levelCheck` and `scheduler.levelReorg` are in `levels.ts`, and `scheduler.scenarioRun` is in `scenario-run.ts`.
 * `scheduler.multiqueue` is in `multiqueue.ts`, and `scheduler.multiqueueReplay` is in `multiqueue-replay.ts`.
 * The procedures of the simulator are in `simulate.ts`, and `scheduler.worth` is in `worth.ts`.
 * `scheduler.prune` is in `prune.ts`. `scheduler.load` and `scheduler.loadCompare` are in `load.ts`.
 * The list `schedulerProcedures` holds each of them.
 *
 * Each procedure uses the plain function of `@mark1russell7/scheduler` with the policies of that package. The engine stays pure:
 * a procedure has no effect, and the time comes from the input. The telemetry is in the wrapper only.
 */
import {
  comparePlans,
  explain,
  forwardRun,
  parseScenarioPolicy,
  placeJob,
  planPicks,
  policyTable,
  recordTick,
  replay,
  stateAt,
  tick,
  type Explanation,
  type ForwardInput,
  type ForwardRun,
  type ParsedScenarioPolicy,
  type Placement,
  type PlacementInput,
  type Plan,
  type PlanComparison,
  type PlanInput,
  type PlanState,
  type PolicyRow,
  type RecordedTick,
  type SchedulerState,
  type TickResult,
} from "@mark1russell7/scheduler";
import { contextChoice, simulateTopologies, type ContextChoice, type TopologySimulation } from "@mark1russell7/scheduler/topology";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import {
  compareInputSchema,
  compareOutputSchema,
  contextChoiceInputSchema,
  contextChoiceOutputSchema,
  explainInputSchema,
  explainOutputSchema,
  forwardInputSchema,
  forwardOutputSchema,
  picksOutputSchema,
  placeInputSchema,
  placeOutputSchema,
  planInputSchema,
  planSchema,
  replayInputSchema,
  scenarioPolicyInputSchema,
  scenarioPolicyOutputSchema,
  stateInputSchema,
  stateOutputSchema,
  tableInputSchema,
  tableOutputSchema,
  tickInputSchema,
  tickOutputSchema,
  topologyInputSchema,
  topologyOutputSchema,
  type CompareInput,
  type ContextChoiceInput,
  type ExplainInput,
  type ReplayInput,
  type ScenarioPolicyInput,
  type StateInput,
  type TableInput,
  type TickInput,
} from "./schemas.ts";
import { contextProcedures } from "./context.ts";
import { schedulerMultiqueueReplay } from "./multiqueue-replay.ts";
import { schedulerMultiqueue } from "./multiqueue.ts";
import { schedulerWorth } from "./worth.ts";
import { schedulerLevelCheck, schedulerLevelReorg } from "./levels.ts";
import { schedulerLoad, schedulerLoadCompare } from "./load.ts";
import { schedulerPace } from "./pace.ts";
import { schedulerPlanValue } from "./plan-value.ts";
import { schedulerPool, schedulerPoolAccounts } from "./pool.ts";
import { schedulerPrune } from "./prune.ts";
import { schedulerScenarioRun } from "./scenario-run.ts";
import { schedulerScenarioScores } from "./scenario-scores.ts";
import { simulateProcedures } from "./simulate.ts";
import type { TopologyInput } from "@mark1russell7/scheduler/topology";
import { schedulerSlope } from "./slope.ts";
import { observed, type Counts } from "./telemetry.ts";

/** This function gives the counts of a state for the telemetry. */
function stateCounts(state: SchedulerState): Counts {
  return { "scheduler.jobs.waiting": state.waiting.length, "scheduler.jobs.running": state.running.length };
}

/** This function gives the count of the picks with a loan. */
function loansGiven(picks: readonly { readonly loan?: unknown }[]): number {
  return picks.filter((pick) => pick.loan !== undefined).length;
}

/** This function gives the counts of the picks and of the loans of a result. A loan that stopped a job is also in the count of the stops. */
function pickCounts(result: Pick<TickResult, "loanEnds"> & { readonly picks: readonly { readonly loan?: unknown }[] }): Counts {
  const ends = result.loanEnds ?? [];
  return {
    "scheduler.picks": result.picks.length,
    "scheduler.loans.given": loansGiven(result.picks),
    "scheduler.loans.ended": ends.length,
    "scheduler.loans.stopped": ends.filter((each) => each.end !== "returned").length,
  };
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
        {
          path: ["scheduler", "tick"],
          policy: input.policy,
          input: stateCounts(input.state),
          output: (result: TickResult) => pickCounts(result),
        },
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
          policy: input.policy,
          input: { ...stateCounts(input.state), "scheduler.events": input.events.length },
          output: (result: TickResult) => pickCounts(result),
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
          policy: input.policy,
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
          policy: input.policy,
          input: stateCounts(input.state),
          output: (result: ForwardRun) => ({ ...pickCounts(result), "scheduler.jobs.unplanned": result.unplanned.length }),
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
          policy: input.policy,
          input: stateCounts(input.state),
          output: (result: RecordedTick) => ({ ...pickCounts(result), "scheduler.jobs.passed": passedCount(result.records) }),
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
          policy: input.policy,
          input: stateCounts(input.state),
          output: (result: Plan) => ({
            "scheduler.picks": result.picks.length,
            "scheduler.loans.given": loansGiven(result.picks),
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
  .meta({ description: "Compare two plans, and give the change of each job: earlier, later, on another worker, another end, another place in the order, added or dropped", output: "json", effects: PURE_EFFECTS })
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

/** The procedure `scheduler.place`: the machine of a job in a pool of machines. */
export const schedulerPlace: AnyProcedure = createProcedure()
  .path(["scheduler", "place"])
  .input(placeInputSchema)
  .output(placeOutputSchema)
  .meta({ description: "Give the machine of a pool where a job is ready first, with the time to copy its files, and the state of each machine", output: "json", effects: PURE_EFFECTS })
  .handler(
    async (input: PlacementInput): Promise<Placement> =>
      observed(
        {
          path: ["scheduler", "place"],
          input: { "scheduler.machines": input.machines.length },
          output: ({ machine, options }: Placement) => ({
            "scheduler.machines.room": options.filter(({ fit }) => fit === "room").length,
            "scheduler.machines.refused": options.filter(({ fit }) => fit === "zone" || fit === "small").length,
            "scheduler.jobs.moved": machine === null || machine === input.job.home ? 0 : 1,
            "scheduler.jobs.unplaced": machine === null ? 1 : 0,
          }),
        },
        () => placeJob(input),
      ),
  )
  .build();

/** This function gives the count of the jobs that start in all rows of a table. */
function startedCount(rows: readonly PolicyRow[]): number {
  return rows.reduce((sum, row) => sum + row.started, 0);
}

/** The procedure `scheduler.table`: the replay table, one forward run for each policy on the same input. */
export const schedulerTable: AnyProcedure = createProcedure()
  .path(["scheduler", "table"])
  .input(tableInputSchema)
  .output(tableOutputSchema)
  .meta({
    description: "Run each policy forward on the same jobs, and give for each policy the waits of the jobs and the use of each resource",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(async (input: TableInput): Promise<PolicyRow[]> => {
    const { policies, ...run } = input;
    return observed(
      {
        path: ["scheduler", "table"],
        policy: policies,
        input: { ...stateCounts(input.state), "scheduler.policies": policies.length },
        output: (rows: PolicyRow[]) => ({ "scheduler.picks": startedCount(rows) }),
      },
      () => policyTable(run, policies),
    );
  })
  .build();

/** The procedure `scheduler.scenarioPolicy`: the policy of a scenario block, with each param, or the problems of the block. */
export const schedulerScenarioPolicy: AnyProcedure = createProcedure()
  .path(["scheduler", "scenarioPolicy"])
  .input(scenarioPolicyInputSchema)
  .output(scenarioPolicyOutputSchema)
  .meta({
    description: "Read the policy block of a scenario by the config check of its strategy space, and give the policy with each param or the problems",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: ScenarioPolicyInput): Promise<ParsedScenarioPolicy> =>
      observed(
        {
          path: ["scheduler", "scenarioPolicy"],
          input: {},
          output: (result: ParsedScenarioPolicy) => ({ "scheduler.problems": result.problems.length }),
        },
        () => parseScenarioPolicy(input.policy),
      ),
  )
  .build();

/** The procedure `scheduler.topology`: a seeded simulation of each topology of the policy space on the same items. */
export const schedulerTopology: AnyProcedure = createProcedure()
  .path(["scheduler", "topology"])
  .input(topologyInputSchema)
  .output(topologyOutputSchema)
  .meta({
    description: "Run each topology of the policy space on the same items and draws, and give the cost in each unit, the workers, the finish, the peaks and the CI money, with bands and a run record",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: TopologyInput): Promise<TopologySimulation> =>
      observed(
        {
          path: ["scheduler", "topology"],
          input: { "scheduler.items": input.items.length, "scheduler.policies": input.policies.length, "scheduler.runs": input.runs },
          output: (result: TopologySimulation) => ({ "scheduler.rows": result.rows.length }),
        },
        () => simulateTopologies(input),
      ),
  )
  .build();

/** The procedure `scheduler.contextChoice`: the cost of each context policy for one item, and the policy of the rule. */
export const schedulerContextChoice: AnyProcedure = createProcedure()
  .path(["scheduler", "contextChoice"])
  .input(contextChoiceInputSchema)
  .output(contextChoiceOutputSchema)
  .meta({
    description: "Give the cost of continue, clear, fresh, fork and resume for one item, and the context policy that the rule chooses",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: ContextChoiceInput): Promise<ContextChoice> =>
      observed(
        {
          path: ["scheduler", "contextChoice"],
          input: { "scheduler.item.calls": input.calls },
          output: (result: ContextChoice) => ({ "scheduler.policies": Object.keys(result.costs).length }),
        },
        () => contextChoice(input.calls, input.context, input.weights, input.options),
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
  schedulerPlace,
  schedulerTable,
  schedulerScenarioPolicy,
  ...contextProcedures,
  schedulerTopology,
  schedulerContextChoice,
  schedulerPace,
  schedulerPool,
  schedulerPoolAccounts,
  schedulerPlanValue,
  schedulerSlope,
  schedulerLevelCheck,
  schedulerLevelReorg,
  schedulerScenarioRun,
  schedulerScenarioScores,
  schedulerMultiqueue,
  schedulerMultiqueueReplay,
  schedulerWorth,
  ...simulateProcedures,
  schedulerPrune,
  schedulerLoad,
  schedulerLoadCompare,
];
