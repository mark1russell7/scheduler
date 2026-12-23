import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FORWARD_CASES, FORWARD_SEED, forwardCase, forwardHash, type ForwardRecord, type PickRecord, type UnplannedRecord } from "../test/forward-inputs.ts";
import { forwardRun, type ForwardInput, type ForwardRun } from "./forward.ts";

/**
 * The golden record of the forward run: the picks of the first implementation of the forward plan.
 *
 * - `focus` is a recorded plan of a real queue of work, with its input. Its ids, keys and times are neutral.
 * - `cases` has the picks for the seeded inputs of `forward-inputs.ts`, in their order.
 *
 * A pick that changes is a breaking change of the run, so do not make the record again from this package.
 * A breaking change of the order updates only the records that it changes, and its changeset tells why.
 */
interface ForwardGolden {
  readonly schema: "forward-golden/1";
  readonly seed: number;
  readonly focus: { readonly input: ForwardInput; readonly picks: readonly PickRecord[]; readonly unplanned: readonly UnplannedRecord[] };
  readonly cases: readonly ForwardRecord[];
}

const GOLDEN = JSON.parse(readFileSync(new URL("../test/forward-golden.json", import.meta.url), "utf8")) as ForwardGolden;

/** This function gives the picks of a run in the form of the record. */
function picksForm(run: ForwardRun): PickRecord[] {
  return run.picks.map((pick) => [pick.job, pick.lane, pick.start, pick.end, pick.levels[0]?.target ?? NaN, pick.levels[0]?.load ?? NaN, pick.levels[0]?.aging ?? NaN] as const);
}

/** This function gives the jobs that do not start in a run in the form of the record. */
function unplannedForm(run: ForwardRun): UnplannedRecord[] {
  return run.unplanned.map((each) => [each.job, each.reason.kind, each.reason.kind === "horizon" ? [] : each.reason.jobs] as const);
}

describe("the forward run against the record of its first implementation", () => {
  it("has the recorded plan of a real queue and one record for each seeded input", () => {
    expect(GOLDEN.schema).toBe("forward-golden/1");
    expect(GOLDEN.seed).toBe(FORWARD_SEED);
    expect(GOLDEN.cases).toHaveLength(FORWARD_CASES);
    // The recorded plan has three lanes, nine queues, jobs that run at the start, jobs outside the state and served runs.
    const { state } = GOLDEN.focus.input;
    expect(state.tree.queues).toHaveLength(9);
    expect(GOLDEN.focus.input.lanes?.lanes).toHaveLength(3);
    expect(state.waiting.length).toBeGreaterThan(300);
    expect(state.running.length).toBeGreaterThan(10);
    expect(Object.keys(GOLDEN.focus.input.outside ?? {}).length).toBeGreaterThan(10);
    expect(state.ended.length).toBeGreaterThan(10);
  });

  it("gives the recorded picks, lanes, starts and ends for the recorded plan of a real queue", () => {
    const run = forwardRun(GOLDEN.focus.input);
    expect(picksForm(run)).toEqual(GOLDEN.focus.picks);
    expect(unplannedForm(run)).toEqual(GOLDEN.focus.unplanned);
    expect(run.picks.length).toBeGreaterThan(200);
  });

  it("gives the recorded picks and reasons for each seeded input", () => {
    let picks = 0;
    const kinds = new Set<string>();
    for (let index = 0; index < FORWARD_CASES; index += 1) {
      const input = forwardCase(index);
      const record = GOLDEN.cases[index];
      // The hash shows a change of the generator of the inputs.
      expect(forwardHash(input), `the input ${index}`).toBe(record?.input);
      const run = forwardRun(input);
      expect(picksForm(run), `the picks of the input ${index}`).toEqual(record?.picks);
      expect(unplannedForm(run), `the jobs that do not start in the input ${index}`).toEqual(record?.unplanned);
      picks += run.picks.length;
      for (const each of run.unplanned) kinds.add(each.reason.kind);
    }
    expect(picks).toBeGreaterThan(900);
    expect([...kinds].sort()).toEqual(["horizon", "late", "outside"]);
  });

  it("catches a change of the order of the lanes", () => {
    // The lanes in the reverse order give other lanes to the picks. Thus the record holds the tie rule of the lanes.
    const input = GOLDEN.focus.input;
    const lanes = input.lanes;
    if (lanes === undefined) throw new Error("The recorded plan has lanes.");
    const run = forwardRun({ ...input, lanes: { ...lanes, lanes: [...lanes.lanes].reverse() } });
    expect(picksForm(run)).not.toEqual(GOLDEN.focus.picks);
  });
});
