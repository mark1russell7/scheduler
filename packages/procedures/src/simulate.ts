/**
 * The procedures of the simulator: `scheduler.simulate`, `scheduler.simulateCompare`, `scheduler.simulateSpeedups`, `scheduler.simulateReplay`
 * and `scheduler.sizeFit`.
 *
 * Each procedure uses one plain function of `@mark1russell7/scheduler/simulate`. A simulation is pure: the same input and the same seed
 * give the same result. The engine refuses an input with a problem, with the problems of `simulationProblems`.
 */
import type { PolicySpec } from "@mark1russell7/scheduler";
import {
  compareSimulations,
  fitSizeLaws,
  replaySimulation,
  simulate,
  simulateSpeedups,
  SIMULATION_MAX_RUNS,
  SIMULATION_SCHEMA,
  type ComparedPolicy,
  type ComparisonRow,
  type JobWorth,
  type MeanInterval,
  type Replay,
  type Simulation,
  type SimulationInput,
  type SimulationRecord,
  type SizeFit,
  type SizeRecord,
  type SpeedupComparison,
  type SpeedupVariant,
  type ValueCurve,
} from "@mark1russell7/scheduler/simulate";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { policySchema, treeSchema } from "./schemas.ts";
import { observed, type Counts } from "./telemetry.ts";

/** The input of `scheduler.simulateCompare`: the input of a simulation, with a list of policies in place of one policy. */
export interface SimulateCompareInput extends Omit<SimulationInput, "policy"> {
  /** The policies, each with its label. The first one is the base of the differences. */
  readonly policies: readonly ComparedPolicy[];
}

/** The result of `scheduler.simulateCompare`. */
export interface SimulateCompareResult {
  /** One row for each policy, in the order of the input. */
  readonly rows: readonly ComparisonRow[];
}

/** The input of `scheduler.simulateSpeedups`: the input of a simulation, with a list of variants of its speedup edges. */
export interface SimulateSpeedupsInput extends SimulationInput {
  /** The variants, each with its label and its own speedup edges. */
  readonly variants: readonly SpeedupVariant[];
}

/** The input of `scheduler.simulateReplay`. */
export interface SimulateReplayInput {
  /** The stored record: the field `record` of a simulation. */
  readonly record: SimulationRecord;
  /** The input of the stored run. */
  readonly input: SimulationInput;
}

/** The input of `scheduler.sizeFit`. */
export interface SizeFitInput {
  /** The measured sizes. */
  readonly records: readonly SizeRecord[];
}

const sizeLaw = z.looseObject({
  median: z.number().describe("The median, in days, above 0"),
  spread: z.number().describe("The SD of the natural logs of the values, 0 or more"),
});
const sizeRef = z.union([z.string(), z.number()]).describe("The key of a size class in sizes, or a fixed work time in days");

const target = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("workers") }),
  z.looseObject({ kind: z.literal("queue"), queue: z.string() }),
  z.looseObject({ kind: z.literal("group"), group: z.string() }),
  z.looseObject({ kind: z.literal("review") }),
]);

const speedups = z.array(z.looseObject({ job: z.string(), factor: z.number().describe("The factor, above 0. A factor above 1 makes the target faster"), target }));

/** The fields of the input of a simulation, less the policy. */
const runFields = {
  jobs: z
    .array(
      z.looseObject({
        id: z.string(),
        size: sizeRef,
        value: z.number().optional().describe("The value that the job gives on each day after it ships. The default is 0"),
        deps: z.array(z.string()).optional().describe("The ids of the jobs that must ship first"),
        group: z.string().optional().describe("The group of the job. Each group gets a finish date"),
        queue: z.string().optional().describe("The id of the queue of the job. The default is work"),
        priority: z.number().optional().describe("The priority. The value 0 comes first"),
        deadline: z.number().optional().describe("The day at which the job is due, from the start"),
        since: z.number().optional().describe("The day from which the job waits, from the start"),
      }),
    )
    .describe("The jobs at the start"),
  sizes: z.record(z.string(), sizeLaw).optional().describe("The size law of each size class, by key"),
  workers: z
    .union([z.number(), z.array(z.looseObject({ day: z.number(), count: z.number() }))])
    .describe("The count of the workers, or the counts by day. The first step of a list is at day 0"),
  horizonDays: z.number().describe("The length of the simulation, in days, above 0"),
  runs: z.number().int().min(1).max(SIMULATION_MAX_RUNS).describe("The count of the runs. The time of the call grows with it"),
  seed: z.number().describe("The seed of the simulation. The same seed gives the same result"),
  review: z
    .looseObject({
      delay: sizeLaw,
      fixChance: z.number().describe("The chance of one more fix round after each review result, from 0 to 1"),
      fixDelay: sizeLaw,
      maxRounds: z.number().optional().describe("The most fix rounds of one job. The default is 3"),
    })
    .optional()
    .describe("The review stage between the end of the work and the ship time"),
  speedups: speedups.optional().describe("The edges that make a target faster from the ship time of a job"),
  arrivals: z
    .array(
      z.looseObject({
        id: z.string(),
        rate: z.number().describe("The mean count of new jobs on each day, 0 or more"),
        size: sizeRef,
        value: z.number().optional(),
        queue: z.string().optional(),
        group: z.string().optional(),
        priority: z.number().optional(),
      }),
    )
    .optional()
    .describe("The streams of new jobs"),
  tree: treeSchema.optional().describe("The tree of the queues. The default has one queue with the share 1 for each named queue"),
  worthDays: z.number().optional().describe("The days of the area of the worth and of the value volume. The default is 30"),
  worthOf: z.array(z.string()).optional().describe("The jobs that get a worth. Each job costs two runs for each seed. An empty list gives no worth"),
  window: z.number().optional().describe("The days of the window of the velocity and the acceleration. The default is 7"),
  keepRuns: z.boolean().optional().describe("With true, the result keeps the record of each run"),
};

/** The schema of the input of `scheduler.simulate`. */
export const simulateInputSchema: z.ZodType<SimulationInput> = z.strictObject({ ...runFields, policy: policySchema });

/** The schema of the input of `scheduler.simulateCompare`. */
export const simulateCompareInputSchema: z.ZodType<SimulateCompareInput> = z.strictObject({
  ...runFields,
  policies: z.array(z.looseObject({ label: z.string(), policy: policySchema })).describe("The policies, each with its label. The first one is the base of the differences"),
});

/** The schema of the input of `scheduler.simulateSpeedups`. */
export const simulateSpeedupsInputSchema: z.ZodType<SimulateSpeedupsInput> = z.strictObject({
  ...runFields,
  policy: policySchema,
  variants: z
    .array(z.looseObject({ label: z.string().describe("The label of the variant. Each label is in the list one time"), speedups: speedups.describe("The speedup edges of the variant, in place of the edges of the input") }))
    .describe("The variants of the speedup edges. Each variant shares the first part of each run with the base"),
});

const intervalFields = {
  estimate: z.number().describe("The mean over the runs"),
  low: z.number(),
  high: z.number(),
  level: z.number(),
  n: z.number().describe("The count of the runs of the mean"),
};
const interval: z.ZodType<MeanInterval> = z.looseObject(intervalFields);
const worth: z.ZodType<JobWorth> = z.looseObject({ job: z.string(), ...intervalFields });
const bands = z.array(z.looseObject({ p10: z.number(), p50: z.number(), p90: z.number() }));
const curve: z.ZodType<ValueCurve> = z.looseObject({
  days: z.array(z.number()),
  value: bands.describe("The value of the shipped jobs at each day"),
  velocity: bands.describe("The change of the value for each day over the window"),
  acceleration: bands.describe("The change of the velocity for each day over the window"),
});
const dayOf = z.record(z.string(), z.number().nullable());
const shares = z.record(z.string(), z.number());

const record: z.ZodType<SimulationRecord> = z.looseObject({
  schema: z.literal(SIMULATION_SCHEMA),
  input: z.string().describe("The content hash of the input"),
  policy: policySchema,
  seed: z.number(),
  seeds: z.array(z.number()).describe("The seed of each run, in order"),
  horizonDays: z.number(),
  worthDays: z.number(),
  curve,
  volume: interval,
  worth: z.array(worth),
});

/** The schema of the output of `scheduler.simulate`. */
export const simulateOutputSchema: z.ZodType<Simulation> = z.looseObject({
  curve: curve.describe("The value curve on the grid of whole days, with bands over the runs"),
  volume: interval.describe("The mean area under the value curve over the worth days"),
  groups: z
    .array(
      z.looseObject({
        group: z.string(),
        p50: z.number().nullable().describe("The finish day at p50, or null when the group does not finish"),
        p80: z.number().nullable().describe("The finish day at p80, or null when the group does not finish"),
        finished: z.number().describe("The share of the runs in which the group finishes"),
        chain: shares.describe("The share of the finished runs with each job on the longest chain"),
      }),
    )
    .describe("The finish of each group"),
  critical: shares.describe("The critical index of each job, from 0 to 1"),
  worth: z.array(worth).describe("The worth of each job of the list worthOf"),
  record: record.describe("The record of the simulation. The procedure scheduler.simulateReplay checks it"),
  runs: z
    .array(z.looseObject({ seed: z.number(), starts: dayOf, ships: dayOf, volume: z.number() }))
    .optional()
    .describe("The record of each run, with the option keepRuns"),
});

/** The schema of the output of `scheduler.simulateCompare`. */
export const simulateCompareOutputSchema: z.ZodType<SimulateCompareResult> = z.looseObject({
  rows: z.array(z.looseObject({ label: z.string(), simulation: simulateOutputSchema, difference: interval })).describe("One row for each policy, with the paired difference of its value volume from the first policy"),
});

/** The schema of the output of `scheduler.simulateSpeedups`. */
export const simulateSpeedupsOutputSchema: z.ZodType<SpeedupComparison> = z.looseObject({
  base: simulateOutputSchema.describe("The simulation of the input itself. It has a worth only for the jobs of worthOf, and for no job without this list"),
  rows: z
    .array(
      z.looseObject({
        label: z.string(),
        volume: interval.describe("The mean area under the value curve of the variant"),
        difference: interval.describe("The paired difference of the value volume from the base"),
        equalRuns: z.number().describe("The count of the runs in which the variant has the same answer as the base, with no second run"),
      }),
    )
    .describe("One row for each variant, in the order of the input"),
});

/** The schema of the input of `scheduler.simulateReplay`. */
export const simulateReplayInputSchema: z.ZodType<SimulateReplayInput> = z.strictObject({
  record: record.describe("The stored record of a simulation"),
  input: simulateInputSchema.describe("The input of the stored simulation"),
});

/** The schema of the output of `scheduler.simulateReplay`. */
export const simulateReplayOutputSchema: z.ZodType<Replay> = z.looseObject({
  same: z.boolean().describe("True when a new run gives the same record"),
  record: record.optional().describe("The new record. It is absent when no run is done"),
  problems: z.array(z.string()).describe("The fields of the record that differ, or the reason that no run is done"),
});

/** The schema of the input of `scheduler.sizeFit`. */
export const sizeFitInputSchema: z.ZodType<SizeFitInput> = z.strictObject({
  records: z.array(z.looseObject({ size: z.string().describe("The size class of the job"), days: z.number().describe("The time from the start to the ship, in days") })).describe("The measured sizes"),
});

/** The schema of the output of `scheduler.sizeFit`. */
export const sizeFitOutputSchema: z.ZodType<SizeFit> = z.looseObject({
  laws: z.record(z.string(), z.looseObject({ median: z.number(), spread: z.number(), n: z.number() })).describe("The law of each class. It is a good value of the field sizes of a simulation"),
  skipped: z.array(z.looseObject({ size: z.string(), reason: z.string() })).describe("The classes with no fit, each with the reason"),
});

/** This function gives the counts of the input of a simulation. */
function inputCounts(input: Omit<SimulationInput, "policy">): Counts {
  return { "scheduler.jobs": input.jobs.length, "scheduler.runs": input.runs, "scheduler.streams": input.arrivals?.length ?? 0 };
}

/** The procedure `scheduler.simulate`: a seeded Monte Carlo of a policy over the dependency graph of the jobs. */
export const schedulerSimulate: AnyProcedure = createProcedure()
  .path(["scheduler", "simulate"])
  .input(simulateInputSchema)
  .output(simulateOutputSchema)
  .meta({
    description: "Simulate a policy on jobs with uncertain sizes, and give the value curve with bands, the finish of each group, the critical index and the worth of each job",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: SimulationInput): Promise<Simulation> =>
      observed(
        {
          path: ["scheduler", "simulate"],
          policy: input.policy,
          input: inputCounts(input),
          output: (result: Simulation) => ({ "scheduler.groups": result.groups.length, "scheduler.jobs.valued": result.worth.length }),
        },
        () => simulate(input),
      ),
  )
  .build();

/** The procedure `scheduler.simulateCompare`: one simulation for each policy on the same seeds. */
export const schedulerSimulateCompare: AnyProcedure = createProcedure()
  .path(["scheduler", "simulateCompare"])
  .input(simulateCompareInputSchema)
  .output(simulateCompareOutputSchema)
  .meta({
    description: "Simulate each policy of a list on the same jobs and the same seeds, and give the paired difference of its value from the first policy",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(async (input: SimulateCompareInput): Promise<SimulateCompareResult> => {
    const { policies, ...run } = input;
    const specs: PolicySpec[] = policies.map(({ policy }) => policy);
    return observed(
      {
        path: ["scheduler", "simulateCompare"],
        policy: specs,
        input: { ...inputCounts(run), "scheduler.policies": policies.length },
        output: ({ rows }: SimulateCompareResult) => ({ "scheduler.rows": rows.length }),
      },
      // The compare gives each row its own policy, so the policy of its input has no effect on a result.
      () => ({ rows: compareSimulations({ ...run, policy: specs[0] ?? { kind: "fifo" } }, policies) }),
    );
  })
  .build();

/** The procedure `scheduler.simulateSpeedups`: one simulation and its variants with other speedup edges, on the same seeds. */
export const schedulerSimulateSpeedups: AnyProcedure = createProcedure()
  .path(["scheduler", "simulateSpeedups"])
  .input(simulateSpeedupsInputSchema)
  .output(simulateSpeedupsOutputSchema)
  .meta({
    description: "Simulate a policy, and give the value of each variant with other speedup edges. Each variant shares the first part of each run, so a long list costs less than one call for each variant",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(async (input: SimulateSpeedupsInput): Promise<SpeedupComparison> => {
    const { variants, ...run } = input;
    return observed(
      {
        path: ["scheduler", "simulateSpeedups"],
        policy: input.policy,
        input: { ...inputCounts(run), "scheduler.variants": variants.length },
        output: ({ rows }: SpeedupComparison) => ({ "scheduler.rows": rows.length, "scheduler.runs.equal": rows.reduce((sum, row) => sum + row.equalRuns, 0) }),
      },
      () => simulateSpeedups(run, variants),
    );
  })
  .build();

/** The procedure `scheduler.simulateReplay`: the check that the input of a stored record gives the same record again. */
export const schedulerSimulateReplay: AnyProcedure = createProcedure()
  .path(["scheduler", "simulateReplay"])
  .input(simulateReplayInputSchema)
  .output(simulateReplayOutputSchema)
  .meta({
    description: "Run the input of a stored simulation record again, and tell if the new record is the same or which fields differ",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async ({ record: stored, input }: SimulateReplayInput): Promise<Replay> =>
      observed(
        {
          path: ["scheduler", "simulateReplay"],
          policy: input.policy,
          input: inputCounts(input),
          output: (result: Replay) => ({ "scheduler.replay.same": Number(result.same), "scheduler.problems": result.problems.length }),
        },
        () => replaySimulation(stored, input),
      ),
  )
  .build();

/** The procedure `scheduler.sizeFit`: the lognormal size law of each size class from measured sizes. */
export const schedulerSizeFit: AnyProcedure = createProcedure()
  .path(["scheduler", "sizeFit"])
  .input(sizeFitInputSchema)
  .output(sizeFitOutputSchema)
  .meta({
    description: "Fit the lognormal size law of each size class from measured sizes, for the field sizes of a simulation",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async ({ records }: SizeFitInput): Promise<SizeFit> =>
      observed(
        {
          path: ["scheduler", "sizeFit"],
          input: { "scheduler.sizes": records.length },
          output: (result: SizeFit) => ({ "scheduler.classes": Object.keys(result.laws).length, "scheduler.classes.skipped": result.skipped.length }),
        },
        () => fitSizeLaws(records),
      ),
  )
  .build();

/** The procedures of the simulator. */
export const simulateProcedures: readonly AnyProcedure[] = [schedulerSimulate, schedulerSimulateCompare, schedulerSimulateSpeedups, schedulerSimulateReplay, schedulerSizeFit];
