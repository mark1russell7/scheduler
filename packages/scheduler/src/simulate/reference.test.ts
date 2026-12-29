/**
 * The property tests of the shared runs. Each run of the simulator has the same bytes as the run of the release 0.2.1, which starts at
 * the time 0 and calls the general tick. The answers of the shared function have the same bytes as a simulation of each changed input.
 */
import { canonicalJson, random } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as reference from "../../test/reference-run.ts";
import { resultHash, simulationGolden } from "../../test/simulation-golden.ts";
import { INPUT_POLICIES, simulationInput, speedupEdges } from "../../test/simulation-inputs.ts";
import { POLICIES } from "../policies.ts";
import { policyRegistry, resolvePolicy, type PolicyDefinition } from "../policy.ts";
import { simulate, simulateSpeedups, simulationProblems, simulationSeeds, type SimulationInput, type SpeedupVariant } from "./index.ts";
import { plannedEdges, runOnce, runPlan, type RunOutcome } from "./run.ts";

const seedArb = fc.nat(0xffff_ffff);

/** This function gives the canonical text of a run of the simulator: the start and the ship of each job, by id. */
function runText({ jobs, starts, ships }: RunOutcome): string {
  const times = (list: readonly (number | undefined)[]): Record<string, number> => Object.fromEntries(jobs.flatMap(({ id }, place) => (list[place] === undefined ? [] : [[id, list[place] as number]])));
  return canonicalJson({ jobs: jobs.map(({ id, value }) => [id, value]), starts: times(starts), ships: times(ships) });
}

/** This function gives the canonical text of a reference run, in the form of `runText`. */
function referenceText({ jobs, starts, ships }: reference.RunOutcome): string {
  return canonicalJson({ jobs: jobs.map(({ id, value }) => [id, value]), starts: Object.fromEntries(starts), ships: Object.fromEntries(ships) });
}

/** This function gives some variants of an input: no edges, the edges of the input, the edges without one job, and edges from a seed. */
function variantsOf(input: SimulationInput): SpeedupVariant[] {
  const r = random(input.seed).fork("variants");
  const own = input.speedups ?? [];
  return [
    { label: "none", speedups: [] },
    { label: "same", speedups: own },
    { label: "without", speedups: own.filter((edge) => edge.job !== own[0]?.job) },
    { label: "more", speedups: [...own, ...speedupEdges(r, input.jobs, 2)] },
    { label: "other", speedups: speedupEdges(r, input.jobs, 3) },
  ];
}

describe("a run of the simulator", () => {
  it("has inputs without a problem, and each feature is in many of them", () => {
    const inputs = Array.from({ length: 200 }, (_, seed) => simulationInput(seed));
    for (const input of inputs) expect(simulationProblems(input)).toEqual([]);
    const count = (test: (input: SimulationInput) => boolean): number => inputs.filter(test).length;
    expect(count((input) => input.review !== undefined)).toBeGreaterThan(50);
    expect(count((input) => input.arrivals !== undefined)).toBeGreaterThan(50);
    expect(count((input) => typeof input.workers !== "number")).toBeGreaterThan(50);
    expect(count((input) => (input.speedups ?? []).length > 0)).toBeGreaterThan(100);
    expect(count((input) => (input.worthOf ?? []).length > 0)).toBeGreaterThan(100);
    expect(new Set(inputs.map((input) => input.policy.kind)).size).toBe(new Set(INPUT_POLICIES.map((policy) => policy.kind)).size);
  });

  it.each(INPUT_POLICIES)("has the bytes of the reference run, also for the worth and for other speedup edges, with the policy %j", async (spec) => {
    const policy = resolvePolicy(spec, POLICIES);
    await fc.assert(
      fc.property(seedArb, (seed) => {
        const input = simulationInput(seed, spec);
        const plan = runPlan(input);
        const general = reference.runPlan(input);
        const worthOf = (input.worthOf ?? []).map((id) => plan.placeOf.get(id) as number);
        const lists = variantsOf(input).map((variant) => variant.speedups);
        const family = runOnce(plan, seed, policy, { worthOf, edges: lists.map((speedups) => plannedEdges(plan.placeOf, speedups)) });
        expect(runText(family.base)).toBe(referenceText(reference.runOnce(general, seed, policy)));
        family.edges.forEach((outcome, index) => {
          const changed = reference.runPlan({ ...input, speedups: lists[index] ?? [] });
          expect(runText(outcome), `edges ${index}`).toBe(referenceText(reference.runOnce(changed, seed, policy)));
        });
        family.worth.forEach(({ first, inert }, index) => {
          const job = input.worthOf?.[index] as string;
          expect(runText(first), `${job} first`).toBe(referenceText(reference.runOnce(general, seed, policy, { first: job })));
          expect(runText(inert), `${job} inert`).toBe(referenceText(reference.runOnce(general, seed, policy, { first: job, inert: job })));
        });
      }),
      { numRuns: 60, seed: 20_261_225 },
    );
  });
});

describe("the golden record", () => {
  it("has the whole result of the release 0.2.1 for each seeded input: the curve, the finishes, the worth, the record and the runs", () => {
    const { engine, results } = simulationGolden();
    expect(engine).toBe("0.2.1");
    expect(results.length).toBeGreaterThanOrEqual(200);
    expect(new Set(results).size).toBe(results.length);
    expect(results.map((_, seed) => resultHash(simulate, seed))).toEqual(results);
  });
});

describe("a policy of a host", () => {
  /** A policy that starts no job of the priority 3, and that draws the other jobs from the seed of the view. */
  const next: PolicyDefinition["next"] = (view) => {
    const jobs = view.ready.filter((job) => job.priority !== 3);
    return jobs.length === 0 ? null : { job: random(view.seed).pick(jobs).id };
  };
  const registry = policyRegistry([{ kind: "draw", params: [], next }]);

  it("gets the seeds of the reference run, also when it does not start the first job of a worth", () => {
    const policy = resolvePolicy({ kind: "draw" }, registry);
    let held = 0;
    for (let seed = 0; seed < 150; seed += 1) {
      const input = simulationInput(seed);
      const plan = runPlan(input);
      const { worth } = runOnce(plan, seed, policy, { worthOf: input.jobs.map((_, place) => place) });
      worth.forEach(({ first }, place) => {
        const job = input.jobs[place]?.id as string;
        held += Number(plan.jobs[place]?.job.priority === 3);
        expect(runText(first), `${seed} ${job}`).toBe(referenceText(reference.runOnce(reference.runPlan(input), seed, policy, { first: job })));
      });
    }
    expect(held).toBeGreaterThan(100);
  });

  it("gets an error when it chooses a job that cannot start", () => {
    const wrong = policyRegistry([{ kind: "draw", params: [], next: () => ({ job: "no job" }) }]);
    const input = { ...simulationInput(3), jobs: [{ id: "a", size: 1 }], workers: 1, policy: { kind: "draw" }, speedups: [], worthOf: [], tree: undefined };
    expect(() => simulate(input, wrong)).toThrow(new RangeError("The policy draw chose the job no job, which cannot start now."));
  });
});

describe("simulateSpeedups", () => {
  it("gives the bytes of a simulation of each changed input", async () => {
    await fc.assert(
      fc.property(seedArb, (seed) => {
        const input = { ...simulationInput(seed), keepRuns: true };
        const variants = variantsOf(input);
        const { base, rows } = simulateSpeedups(input, variants);
        expect(canonicalJson(base)).toBe(canonicalJson(simulate(input)));
        rows.forEach((row, index) => {
          const alone = simulate({ ...input, speedups: variants[index]?.speedups ?? [], worthOf: [] });
          expect(row.label).toBe(variants[index]?.label);
          expect(canonicalJson(row.volume)).toBe(canonicalJson(alone.volume));
          const gains = (alone.runs ?? []).map((run, at) => run.volume - (base.runs?.[at]?.volume ?? 0));
          expect(row.difference.estimate).toBeCloseTo(gains.reduce((sum, gain) => sum + gain, 0) / gains.length, 9);
          expect(row.difference.n).toBe(input.runs);
          // A run that the changed edges do not change has the starts and the ships of the base.
          const equal = (alone.runs ?? []).filter((run, at) => canonicalJson(run) === canonicalJson(base.runs?.[at])).length;
          expect(row.equalRuns).toBeLessThanOrEqual(equal);
        });
        expect(rows[1]).toMatchObject({ label: "same", equalRuns: input.runs, difference: { estimate: 0, low: 0, high: 0 } });
      }),
      { numRuns: 80, seed: 20_261_225 },
    );
  });

  const input: SimulationInput = {
    jobs: [{ id: "s", size: 1, value: 1 }, { id: "x", size: 4, value: 2, deps: ["s"], queue: "fast" }, { id: "y", size: 2, value: 3, deps: ["x"] }],
    workers: 1,
    horizonDays: 10,
    policy: { kind: "fifo" },
    runs: 3,
    seed: 1,
    speedups: [{ job: "s", factor: 2, target: { kind: "queue", queue: "fast" } }],
  };

  it("gives no worth without the field worthOf, and the difference of each variant from the base", () => {
    const { base, rows } = simulateSpeedups(input, [{ label: "without s", speedups: [] }, { label: "a late edge", speedups: [...(input.speedups ?? []), { job: "y", factor: 9, target: { kind: "workers" } }] }]);
    expect(base.worth).toEqual([]);
    // The base ships s at day 1, x at day 3 and y at day 5. Without the edge, x ships at day 5 and y at day 7.
    expect(base.volume.estimate).toBe(1 * 9 + 2 * 7 + 3 * 5);
    expect(rows.map((row) => [row.label, row.volume.estimate, row.difference.estimate, row.equalRuns])).toEqual([["without s", 9 + 2 * 5 + 3 * 3, -10, 0], ["a late edge", 38, 0, 3]]);
    expect(simulateSpeedups(input, []).rows).toEqual([]);
  });

  it("refuses two equal labels and a variant with a problem, and names the variant", () => {
    expect(() => simulateSpeedups(input, [{ label: "a", speedups: [] }, { label: "a", speedups: [] }])).toThrow(new RangeError("The label a is in the list two times."));
    expect(() => simulateSpeedups(input, [{ label: "bad", speedups: [{ job: "none", factor: 2, target: { kind: "workers" } }] }])).toThrow(/^The variant bad has a problem\. .*none/);
    expect(() => simulateSpeedups({ ...input, runs: 0 }, [])).toThrow(RangeError);
  });

  it("does the work after the first changed time only: the policy gets fewer picks than with one simulation for each variant", () => {
    const picks = (run: (registry: typeof POLICIES) => unknown): number => {
      let count = 0;
      const fifo = POLICIES.get("fifo");
      if (fifo === undefined) throw new Error("The registry has no policy fifo.");
      run(new Map([["fifo", { ...fifo, next: (view, params) => (count++, fifo.next(view, params)) }]]));
      return count;
    };
    // A chain of 40 jobs of one day. The edge of the job k applies after k days, so its variant shares the first k days with the base.
    const jobs = Array.from({ length: 40 }, (_, k) => ({ id: `c${k + 10}`, size: 1, value: 1 }));
    const chain: SimulationInput = { ...input, jobs, horizonDays: 60, runs: 1, speedups: [] };
    const variants = [30, 35, 39].map((k): SpeedupVariant => ({ label: `edge ${k}`, speedups: [{ job: `c${k + 10}`, factor: 2, target: { kind: "workers" } }] }));
    const base = picks((registry) => simulate({ ...chain, worthOf: [] }, registry));
    expect(base).toBeGreaterThanOrEqual(40);
    // The variants add the picks of the last 9 and 4 jobs, and no pick for the last job of the chain.
    expect(picks((registry) => simulateSpeedups(chain, variants, registry)) - base).toBeLessThan(base / 2);
    // The last job opens no job and has no edge, so its inert run is its first run. The worth then costs one more run, not two.
    expect(picks((registry) => simulate({ ...chain, worthOf: ["c49"] }, registry))).toBeLessThan(2.5 * base);
  });

  it("gives the seeds of the base", () => {
    expect(simulateSpeedups(input, []).base.record.seeds).toEqual(simulationSeeds(input));
  });
});
