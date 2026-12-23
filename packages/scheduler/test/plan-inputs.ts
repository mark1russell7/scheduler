/**
 * The inputs of the golden record of the plans: one input with the policy of each kind of scenario.
 *
 * Each input comes from an input of the forward run. A seed adds a score and a due time to the jobs, the flag `first` to a queue,
 * and a last tier with some of the jobs. The data are synthetic, or neutral as in the recorded plan of the forward run.
 */
import { random } from "@mark1russell7/rigor-generators";
import type { ForwardInput } from "../src/forward.ts";
import type { Job } from "../src/model.ts";
import type { PolicyParams } from "../src/policy.ts";
import { scenarioRun } from "../src/scenario-run.ts";
import { FORWARD_SEED, HOUR, forwardCase } from "./forward-inputs.ts";

/** The count of the seeded inputs. */
export const PLAN_CASES = 60;

/** The queue of the last tier of each input. */
export const LAST = "rest";

/** The policies of the record. The sixth policy of a scenario, `worth-per-token`, has the rule of `cost-of-delay` on another score. */
export const PLAN_POLICIES = ["multiqueue", "fair-share", "priority", "cost-of-delay", "due-date"] as const;

/** The name of a policy of the record. */
export type PlanPolicy = (typeof PLAN_POLICIES)[number];

/** The record of one pick: the job, the number of the lane from 0, and the start and the end as minutes after the start of the plan. */
export type PlanPick = readonly [job: string, lane: number, start: number, end: number];

/** The picks of each policy on one input. */
export type PlanPicks = Readonly<Record<PlanPolicy, readonly PlanPick[]>>;

/** The content of the file of the record. */
export interface PlanGolden {
  readonly schema: "plan-golden/1";
  readonly seed: number;
  /** The plans of the recorded queue of work, with the hash of its input. */
  readonly focus: { readonly input: string; readonly picks: PlanPicks };
  /** The plans of each seeded input, in order. */
  readonly cases: readonly { readonly input: string; readonly picks: PlanPicks }[];
}

/** This function adds the facts of a plan to an input of the forward run: scores, due times, a first queue, an urgent rule and a last tier. */
export function planInput(name: string, input: ForwardInput): ForwardInput {
  const r = random(FORWARD_SEED).fork(`plan ${name}`);
  const facts = (job: Job): Job => ({
    ...job,
    ...(r.chance(0.15) ? { queue: LAST } : {}),
    // The scores have few values, so that the order of the state decides many ties.
    score: r.int(0, 8) / 2,
    ...(r.chance(0.5) ? { deadline: input.start + r.int(-4, 20) * 12 * HOUR } : {}),
  });
  const first = r.chance(0.4) ? r.pick(input.state.tree.queues.map((queue) => queue.id)) : null;
  const params: PolicyParams = { ...input.policy.params, ...(r.chance(0.3) ? { urgent: true, urgentMaxPriority: 0 } : {}) };
  return {
    ...input,
    policy: { ...input.policy, params },
    state: {
      ...input.state,
      tree: { queues: input.state.tree.queues.map((queue) => (queue.id === first ? { ...queue, first: true } : queue)), spill: input.state.tree.spill, last: LAST },
      waiting: input.state.waiting.map(facts),
      running: input.state.running.map((run) => ({ ...run, job: facts(run.job) })),
    },
  };
}

/** This function gives the seeded plan input with the number `index`. */
export function planCase(index: number): ForwardInput {
  return planInput(`case ${index}`, forwardCase(index));
}

/** This function gives the input with the policy of a scenario. The policy `multiqueue` keeps the params of the input, also its overdue rule. */
export function withPlanPolicy(input: ForwardInput, id: PlanPolicy): ForwardInput {
  if (id === "multiqueue") return input;
  const run = scenarioRun({ id, params: {} }, input.state.tree);
  return { ...input, policy: run.policy, state: { ...input.state, tree: run.tree } };
}
