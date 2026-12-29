/**
 * A job id is free text. These tests give jobs the ids of the keys of `Object.prototype`, for example `constructor`.
 * A plan does not change with the ids of its jobs, so each such plan equals the plan with other ids.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import { equivariant, relationProperty } from "@mark1russell7/rigor-testkit/metamorphic";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { forwardCase, HOUR } from "../test/forward-inputs.ts";
import { forwardProblems, forwardRun, type ForwardInput, type ForwardRun } from "./forward.ts";
import type { Job } from "./model.ts";
import { planPicks, type Plan } from "./picks.ts";

const OWN_KEYS = Object.getOwnPropertyNames(Object.prototype);

/** This function gives each job id that an input names. */
function jobIds(input: ForwardInput): string[] {
  const { waiting, running, ended } = input.state;
  const live = [...waiting, ...running.map((run) => run.job)];
  return [...new Set([...live.flatMap((job) => [job.id, ...job.deps]), ...ended.map((record) => record.id), ...Object.keys(input.outside ?? {})])];
}

/** This function gives a copy of a value with the new name in place of each text and each key that has a new name. */
function rename<T>(value: T, names: ReadonlyMap<string, string>): T {
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return names.get(item) ?? item;
    if (Array.isArray(item)) return item.map(walk);
    if (typeof item !== "object" || item === null) return item;
    // `Object.fromEntries` makes an own key also for the name `__proto__`.
    return Object.fromEntries(Object.entries(item).map(([key, each]) => [names.get(key) ?? key, walk(each)]));
  };
  return walk(value) as T;
}

/** The inputs of the golden record. Some running jobs have no planned end, so the run takes their durations. */
const inputs: fc.Arbitrary<ForwardInput> = fc.nat({ max: 100_000 }).chain((index) => {
  const input = forwardCase(index);
  return fc.subarray(Object.entries(input.ends ?? {})).map((ends) => ({ ...input, ends: Object.fromEntries(ends) }));
});

/** This function gives new names for some job ids of an input. Each new name is a key of `Object.prototype`. */
function newNames(input: ForwardInput): fc.Arbitrary<ReadonlyMap<string, string>> {
  const ids = jobIds(input);
  const count = Math.min(ids.length, OWN_KEYS.length);
  return fc
    .tuple(fc.shuffledSubarray(ids, { minLength: count, maxLength: count }), fc.shuffledSubarray(OWN_KEYS, { minLength: count, maxLength: count }))
    .map(([from, to]) => new Map(from.map((id, index) => [id, to[index] as string])));
}

interface Output {
  readonly problems: readonly string[];
  readonly run: ForwardRun;
  readonly plan: Plan;
}

describe("job ids that are keys of Object.prototype", () => {
  it("give the same run and the same plan as other ids", async () => {
    const renamed = equivariant<ForwardInput, Output, ReadonlyMap<string, string>>("a new name for each job", {
      param: newNames,
      change: rename,
      map: rename,
    });
    const output = (input: ForwardInput): Output => ({ problems: forwardProblems(input), run: forwardRun(input), plan: planPicks(input) });
    await fc.assert(relationProperty(output, renamed, inputs), { numRuns: 200, seed: seedOf("job ids of Object.prototype") });
  });

  it.each(OWN_KEYS)("check the duration of the running job %s with no planned end", (id) => {
    const job: Job = { id, queue: "a", size: { family: "lognormal", mu: 0, sigma: 1 }, needs: {}, deps: [], priority: 1, affinity: null, since: 0 };
    const input: ForwardInput = {
      state: { resources: [], tree: { queues: [{ id: "a", share: 1 }], spill: null }, waiting: [], running: [{ job, start: 0 }], ended: [], warm: [], seed: 0, ticks: 0 },
      policy: { kind: "multiqueue" },
      start: 0,
      horizonMs: HOUR,
      // The quantile 1 of a lognormal law is not finite.
      durations: { kind: "quantile", p: 1 },
      ends: {},
    };
    expect(forwardProblems(input)).toEqual([`The job ${id} has a duration that is not a finite number of 0 or more.`]);
  });
});
