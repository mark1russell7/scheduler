/**
 * The tests of the determinism gate: its cases, its hashes and its read. The records of these tests are fixtures.
 */
import { describe, expect, it } from "vitest";
import { LOG_CASE, REPLAY_CASES, recordedHash, replayHash, replayRead, type ReplayRun } from "../bench/replay-gate.ts";
import { POLICIES } from "./index.ts";

/** This function gives two good runs of each case. The change `change` edits the runs of one case. */
const runs = (name = "", change: (index: number) => Partial<ReplayRun> = () => ({})): ReplayRun[] =>
  REPLAY_CASES.flatMap((id) => [0, 1].map((index) => ({ case: id, hash: `hash of ${id}`, ...(id === name ? change(index) : {}) })));
const RECORDED = `hash of ${LOG_CASE}`;

describe("the determinism gate", () => {
  it("has the recorded logs and each policy of the registry as its cases", () => {
    expect(REPLAY_CASES).toEqual([LOG_CASE, ...[...POLICIES.keys()].map((kind) => `load/${kind}`)]);
    expect(() => replayHash("load/other")).toThrow(RangeError);
  });

  it("gives the hash of the recorded grants for the replay of the logs, and other hashes for other picks", () => {
    expect(replayHash(LOG_CASE)).toBe(recordedHash());
    expect(replayHash("load/fifo")).toBe(replayHash("load/fifo"));
    expect(replayHash("load/fifo")).not.toBe(replayHash("load/shortest-job"));
  });

  it("passes when the processes of each case give the same hash", () => {
    const read = replayRead(runs(), RECORDED);
    expect(read.outcome).toBe("pass");
    expect(read.cases.map((item) => item.case)).toEqual(REPLAY_CASES);
  });

  it("blocks when one process gives another hash, and when the logs do not give the recorded grants", () => {
    const read = replayRead(runs("load/fifo", (index) => ({ hash: String(index) })), RECORDED);
    expect(read.outcome).toBe("block");
    expect(read.cases.filter((item) => item.outcome === "beyond").map((item) => item.case)).toEqual(["load/fifo"]);
    expect(replayRead(runs(), "another hash").outcome).toBe("block");
  });

  it("gives no read with no runs, with one run of a case and with a run that has no hash", () => {
    expect(replayRead([], RECORDED).outcome).toBe("no read");
    expect(replayRead(runs().slice(1), RECORDED).outcome).toBe("no read");
    const noHash = runs().map((run, index) => (index < 2 ? { case: run.case } : run));
    expect(replayRead(noHash, RECORDED).outcome).toBe("no read");
  });
});
