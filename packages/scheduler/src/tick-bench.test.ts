/**
 * The tests of the tick bench: the seeded loads, the read of the speed gate and the committed limits.
 * The records of these tests are fixtures, so no test reads a clock.
 */
import { readFileSync } from "node:fs";
import { runLimit, type JobRecords, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { REPLAYS, eventLoad, historyLoad, replayWork, simulationLoad } from "../bench/replay-loads.ts";
import { MIN_LIMIT_JOBS, REPLAY_RUNG, caseId, parseCase, tickRead } from "../bench/tick-gate.ts";
import { LOAD_NOW, RUNGS, tickLoad } from "../bench/tick-loads.ts";
import { POLICIES, readyJobs, replay, stateProblems, tick } from "./index.ts";
import { multiqueueReplay } from "./multiqueue/index.ts";
import { simulate, simulationProblems } from "./simulate/index.ts";

const POLICY_NAMES = [...POLICIES.keys()];

/** This function gives the records of one job. The arm head takes `factor` times the time of the base, on each case. */
function job(index: number, factor: number, rungs: readonly (number | typeof REPLAY_RUNG)[] = [10, 100]): JobRecords {
  const records = (ratio: number): PairedTime[] =>
    rungs.flatMap((rung) =>
      (rung === REPLAY_RUNG ? REPLAYS : POLICY_NAMES).flatMap((policy, p) =>
        Array.from({ length: 6 }, (_, round): PairedTime => {
          const a = 10 + ((round * 7 + p * 3 + index) % 5) * 0.01;
          return { case: caseId(rung, policy), round: index * 6 + round, first: round % 2 === 0 ? "a" : "b", a, b: a * ratio };
        }),
      ),
    );
  return { job: String(index), candidate: records(factor), aa: records(1) };
}

const jobs = (factor: number): JobRecords[] => Array.from({ length: MIN_LIMIT_JOBS }, (_, k) => job(k, factor + k * 0.01));

describe("the loads of the tick bench", () => {
  it("has 10, 100, 1000 and 10000 ready jobs, and each job of a load is ready", () => {
    expect(RUNGS).toEqual([10, 100, 1000, 10_000]);
    for (const rung of RUNGS) {
      const state = tickLoad(rung);
      expect(state.waiting).toHaveLength(rung);
      expect(readyJobs(state, LOAD_NOW)).toHaveLength(rung);
    }
  });

  it("gives the same state for the same seed, and another state for another seed", () => {
    expect(tickLoad(100)).toEqual(tickLoad(100));
    expect(tickLoad(100, 1)).not.toEqual(tickLoad(100));
  });

  it("is a good state, and each policy of the registry starts a job and holds a job", () => {
    for (const rung of [10, 100]) {
      const state = tickLoad(rung);
      expect(stateProblems(state)).toEqual([]);
      for (const kind of POLICY_NAMES) {
        const { picks } = tick(state, { kind }, LOAD_NOW);
        expect(picks.length, `${kind} at ${rung}`).toBeGreaterThan(0);
        expect(picks.length, `${kind} at ${rung}`).toBeLessThan(rung);
      }
    }
  });
});

describe("the replays of the speed bench", () => {
  const engine = { replay, multiqueueReplay, simulate };

  it("has 5 or more replays, because the noise band of the gate needs 5 cases", () => {
    expect(REPLAYS.length).toBeGreaterThanOrEqual(5);
  });

  it("gives the same picks at each call, and a good count of picks", () => {
    for (const name of REPLAYS) {
      const work = replayWork(name, engine);
      const picks = work();
      expect(picks.length, name).toBeGreaterThan(50);
      expect(work(), name).toEqual(picks);
      expect(replayWork(name, engine)(), name).toEqual(picks);
    }
    expect(() => replayWork("other", engine)).toThrow(RangeError);
  });

  it("has a seed for each load, and the events do not come from a pick", () => {
    expect(eventLoad()).toEqual(eventLoad());
    expect(eventLoad(1)).not.toEqual(eventLoad());
    expect(historyLoad(80)).toEqual(historyLoad(80));
    expect(historyLoad(80, 1)).not.toEqual(historyLoad(80));
    expect(simulationLoad("fifo")).toEqual(simulationLoad("fifo"));
    expect(simulationLoad("fifo", 1)).not.toEqual(simulationLoad("fifo"));
    expect(simulationProblems(simulationLoad("fifo"))).toEqual([]);
    expect(new Set(eventLoad().events.map((event) => event.type))).toEqual(new Set(["submit", "capacity", "tick"]));
  });
});

describe("the read of the speed gate", () => {
  it("reads the replays as one more group, after the counts of ready jobs", () => {
    const own = (factor: number): JobRecords[] => Array.from({ length: MIN_LIMIT_JOBS }, (_, k) => job(k, factor + k * 0.01, [REPLAY_RUNG, 1000, 10]));
    const limits = { "10": 1.1, "1000": 1.1, [REPLAY_RUNG]: 1.1 };
    expect(tickRead(own(1), limits).rungs.map((rung) => rung.rung)).toEqual(["10", "1000", "replay"]);
    expect(tickRead(own(1), limits).outcome).toBe("pass");
    // Only the replays are above their limit.
    const slow = tickRead(own(1.5), { "10": 2, "1000": 2, [REPLAY_RUNG]: 1.1 });
    expect(slow.outcome).toBe("block");
    expect(slow.rungs.filter((rung) => rung.cases.some((item) => item.outcome === "beyond")).map((rung) => rung.rung)).toEqual(["replay"]);
    expect(tickRead(own(1), { "10": 1.1, "1000": 1.1 }).outcome).toBe("no read");
  });

  it("gives the id of a case and reads it again", () => {
    expect(parseCase(caseId(1000, "shortest-job"))).toEqual({ rung: "1000", name: "shortest-job" });
    expect(parseCase(caseId(REPLAY_RUNG, "lease-log"))).toEqual({ rung: "replay", name: "lease-log" });
    for (const id of ["fifo", "replays/events", "/events", "10/", "x10/fifo"]) expect(() => parseCase(id)).toThrow(RangeError);
  });

  it("gives the limit of 5 jobs as the worst value plus the spread", () => {
    const read = tickRead(jobs(1), {});
    for (const rung of read.rungs) {
      expect(rung.values).toHaveLength(MIN_LIMIT_JOBS);
      expect(rung.derived).toEqual(runLimit(rung.values, { digits: 2 }));
    }
    expect(tickRead(jobs(1).slice(1), {}).rungs.map((rung) => rung.derived)).toEqual([undefined, undefined]);
  });

  it("passes a tick in the limit", () => {
    expect(tickRead(jobs(1), { "10": 1.1, "100": 1.1 }).outcome).toBe("pass");
  });

  it("blocks a slowed tick, also when only one count of ready jobs is slow", () => {
    expect(tickRead(jobs(2), { "10": 1.1, "100": 1.1 }).outcome).toBe("block");
    expect(tickRead(jobs(1.3), { "10": 2, "100": 1.1 }).outcome).toBe("block");
  });

  it("gives no read with no limit, with no records and with a noisy case", () => {
    expect(tickRead(jobs(1), { "10": 1.1 }).outcome).toBe("no read");
    expect(tickRead([], { "10": 1.1 }).outcome).toBe("no read");
    expect(tickRead(jobs(1.09), { "10": 1.1, "100": 1.1 }).outcome).toBe("no read");
  });
});

describe("the limits of the gate", () => {
  const file = JSON.parse(readFileSync(new URL("../bench/tick-limits.json", import.meta.url), "utf8")) as { readonly rungs: Readonly<Record<string, { readonly values: readonly number[]; readonly limit: number }>> };

  it("has a limit for each count of ready jobs and for the replays, and each limit comes from 5 or more CI runs", () => {
    expect(Object.keys(file.rungs)).toEqual([...RUNGS.map(String), REPLAY_RUNG]);
    for (const [rung, entry] of Object.entries(file.rungs)) {
      expect(entry.values.length, rung).toBeGreaterThanOrEqual(MIN_LIMIT_JOBS);
      expect(entry.limit, rung).toBe(runLimit(entry.values, { digits: 2 }).limit);
    }
  });
});
