import { describe, expect, it } from "vitest";
import { GOLDEN_CASES, GOLDEN_SEED, goldenCase, goldenHash } from "../../test/golden-inputs.ts";
import { GOLDEN, recordForm } from "../../test/golden-record.ts";
import { tickOrder } from "../../test/support.ts";
import { multiqueueOrder, multiqueuePick, type MultiqueueInput } from "./index.ts";

/** This function tells if each count of an input is a whole number of 0 or more. The state of the engine holds only such counts. */
function wholeCounts(input: MultiqueueInput): boolean {
  return [...Object.values(input.claims), ...Object.values(input.served ?? {})].every((count) => Number.isInteger(count) && count >= 0);
}

describe("the multiqueue against the record of its first implementation", () => {
  it("has one record for each seeded input", () => {
    expect(GOLDEN.schema).toBe("multiqueue-golden/1");
    expect(GOLDEN.seed).toBe(GOLDEN_SEED);
    expect(GOLDEN.cases).toHaveLength(GOLDEN_CASES);
  });

  it("gives exactly the recorded picks, in the recorded order, for each seeded input", () => {
    let picks = 0;
    for (let index = 0; index < GOLDEN_CASES; index += 1) {
      const item = goldenCase(index);
      const record = GOLDEN.cases[index];
      // The hash shows a change of the generator of the inputs.
      expect(goldenHash(item), `the input ${index}`).toBe(record?.input);
      const order = multiqueueOrder(item.input, item.limit ?? Number.POSITIVE_INFINITY);
      expect(recordForm(order), `the picks of the input ${index}`).toEqual(record?.picks);
      // Each pick holds the candidate object of the input.
      expect(order.every((pick) => item.input.candidates.includes(pick.candidate))).toBe(true);
      picks += order.length;
    }
    expect(picks).toBeGreaterThan(1000);
  });

  it("gives the first recorded pick as the one pick", () => {
    for (let index = 0; index < GOLDEN_CASES; index += 1) {
      const pick = multiqueuePick(goldenCase(index).input);
      expect(recordForm(pick === null ? [] : [pick]), `the input ${index}`).toEqual(GOLDEN.cases[index]?.picks.slice(0, 1));
    }
  });

  it("gives the recorded picks from one tick of the engine, for each seeded input with whole counts", () => {
    let cases = 0;
    for (let index = 0; index < GOLDEN_CASES; index += 1) {
      const item = goldenCase(index);
      if (!wholeCounts(item.input)) continue;
      cases += 1;
      expect(recordForm(tickOrder(item.input, item.limit ?? Number.POSITIVE_INFINITY)), `the input ${index}`).toEqual(GOLDEN.cases[index]?.picks);
    }
    // Most of the seeded inputs have whole counts, so the test examines many inputs.
    expect(cases).toBeGreaterThan(80);
  });
});
