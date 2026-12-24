/**
 * The affinity of a candidate: the share of its files that a recent run also needed. The 10,000 seeded inputs are the check of the rule
 * against the first implementation of the policy, and against the text of the rule.
 */
import { fnv1a32 } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { AFFINITY_CASES, affinityCase } from "../../test/affinity-inputs.ts";
import { multiqueueOrder, type MultiqueueCandidate, type MultiqueueInput, type MultiqueuePick } from "./index.ts";

/** The hash of the picks of the first implementation of the policy, for the 10,000 inputs. Do not make it again from this package. */
const FIRST_PICKS = "34a961b4";

const HOUR = 3_600_000;
const inputs = Array.from({ length: AFFINITY_CASES }, (_, index) => affinityCase(index));

/** This function gives the picks of an input as one text: the ref, the facts of the queue and the rule of each pick. */
const picksLine = (picks: readonly MultiqueuePick[]): string => JSON.stringify(picks.map((pick) => [pick.candidate.ref, pick.target, pick.load, pick.aging, pick.tier]));

/** This function gives the place of a candidate in its queue as numbers, straight from the text of the rule. The smallest number goes first. */
function rankOf(input: MultiqueueInput, candidate: MultiqueueCandidate): number[] {
  const tiers = [input.overdue ?? []].flat();
  const late = tiers.some((tier) => candidate.priority <= tier.maxPriority && input.now - candidate.since >= tier.afterMs);
  const warm = candidate.repo !== null && input.warm.includes(candidate.repo);
  return [candidate.priority, late ? 0 : 1, late ? candidate.since : 0, warm ? 0 : 1, 1 - (candidate.affinity ?? 0), candidate.since, input.candidates.indexOf(candidate)];
}

/** This function compares two lists of numbers from the first number. */
function compare(a: readonly number[], b: readonly number[]): number {
  const at = a.findIndex((value, index) => value !== b[index]);
  return at === -1 ? 0 : (a[at] ?? 0) - (b[at] ?? 0);
}

describe("the affinity of a candidate", () => {
  it("gives the picks of the first implementation for the 10,000 inputs", () => {
    expect(fnv1a32(inputs.map((input) => picksLine(multiqueueOrder(input))).join("\n")).toString(16)).toBe(FIRST_PICKS);
  });

  it("gives the order of the rule in each queue: the priority, an overdue wait, a warm repository, the affinity, the age", () => {
    for (const [index, input] of inputs.entries()) {
      const picks = multiqueueOrder(input).map((pick) => pick.candidate);
      for (const { id } of input.queues) {
        const order = picks.filter((candidate) => candidate.queue === id);
        const expected = input.candidates.filter((candidate) => candidate.queue === id).sort((a, b) => compare(rankOf(input, a), rankOf(input, b)));
        expect(order.map((candidate) => candidate.ref), `the queue ${id} of the input ${index}`).toEqual(expected.map((candidate) => candidate.ref));
      }
    }
  });

  it("changes the picks of many of the inputs, so the inputs examine the rule", () => {
    const without = (input: MultiqueueInput): MultiqueueInput => ({ ...input, candidates: input.candidates.map(({ affinity: _affinity, ...candidate }) => candidate) });
    const refs = (input: MultiqueueInput): string => multiqueueOrder(input).map((pick) => pick.candidate.ref).join();
    expect(inputs.filter((input) => refs(input) !== refs(without(input))).length).toBe(3435);
  });

  it("does not change an order that the caller ranked", () => {
    for (const input of inputs.slice(0, 500)) {
      const rest = { ...input, ranked: true };
      const cold = { ...rest, candidates: rest.candidates.map((candidate) => ({ ...candidate, affinity: 0 })) };
      expect(multiqueueOrder(rest).map((pick) => pick.candidate.ref)).toEqual(multiqueueOrder(cold).map((pick) => pick.candidate.ref));
    }
  });

  it("goes after the warm repository and before the age, and does not hold back an overdue candidate", () => {
    const candidate = (ref: string, waitHours: number, rest: Partial<MultiqueueCandidate> = {}): MultiqueueCandidate => ({ ref, queue: "q", priority: 2, repo: null, since: (48 - waitHours) * HOUR, ...rest });
    const candidates = [candidate("old", 5), candidate("half", 1, { affinity: 0.5 }), candidate("all", 1, { affinity: 1 }), candidate("warm", 1, { repo: "one" }), candidate("better", 1, { priority: 1 })];
    const input: MultiqueueInput = { queues: [{ id: "q", share: 1 }], spill: null, candidates, claims: {}, warm: ["one"], now: 48 * HOUR, agingMs: 0 };
    expect(multiqueueOrder(input).map((pick) => pick.candidate.ref)).toEqual(["better", "warm", "all", "half", "old"]);
    expect(multiqueueOrder({ ...input, overdue: { afterMs: 4 * HOUR, maxPriority: 2 } }).map((pick) => pick.candidate.ref)).toEqual(["better", "old", "warm", "all", "half"]);
  });
});
