/**
 * The tests of the tick bench: the seeded loads, the read of the speed gate and the committed limits.
 * The records of these tests are fixtures, so no test reads a clock.
 */
import { readFileSync } from "node:fs";
import { readTwice, runLimit, type JobRecords, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { REPLAYS, eventLoad, historyLoad, replayWork, simulationLoad } from "../bench/replay-loads.ts";
import { MIN_LIMIT_JOBS, REPLAY_RUNG, ROUNDS, casesToReadAgain, caseId, jobRounds, parseCase, tickRead, tickReadTwice } from "../bench/tick-gate.ts";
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
    }
    expect(() => replayWork("other", engine)).toThrow(RangeError);
  });

  it("gives each new work of a name the same load", () => {
    // This engine keeps its inputs and runs nothing, so the test costs no replay.
    const inputsOf = (name: string): unknown[] => {
      const inputs: unknown[] = [];
      const keep = (...input: unknown[]): never => {
        inputs.push(input);
        return { picks: [], runs: [] } as never;
      };
      replayWork(name, { replay: keep, multiqueueReplay: keep, simulate: keep })();
      return inputs;
    };
    for (const name of REPLAYS) {
      expect(inputsOf(name).length, name).toBeGreaterThan(0);
      expect(inputsOf(name), name).toEqual(inputsOf(name));
    }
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

describe("the second read of the speed gate", () => {
  const LIMITS = { "10": 1.1, "100": 1.1 };
  const OPEN = caseId(100, "fifo");

  /** This function gives the ratio of a round of a loud case. The ratios go from 1 to 1.25, on the two sides of the limit. */
  const loud = (round: number): number => 1 + (round % 3) * 0.125;

  /** This function gives the jobs with one case at the ratio of `ratio`. Each other case is in the limit. */
  function withCase(ratio: number | typeof loud, name = OPEN): JobRecords[] {
    const of = (round: number): number => (typeof ratio === "number" ? ratio : ratio(round));
    return jobs(1).map((own) => ({ ...own, candidate: own.candidate.map((record) => (record.case === name ? { ...record, b: record.a * of(record.round) } : record)) }));
  }

  /** This function gives the records of a second read of the cases `names`. */
  function second(ratio: number | typeof loud, names: readonly string[] = [OPEN]): JobRecords[] {
    const own = (record: PairedTime): boolean => names.includes(record.case);
    return withCase(ratio, names[0]).map((item) => ({ job: `again-${item.job}`, candidate: item.candidate.filter(own), aa: item.aa.filter(own) }));
  }

  /** The first read has one loud case, so its interval has the limit in it. */
  const first = withCase(loud);

  it("names only the cases that the first read did not decide", () => {
    expect(tickRead(first, LIMITS).outcome).toBe("no read");
    expect(casesToReadAgain(tickRead(first, LIMITS))).toEqual([OPEN]);
  });

  it.each([
    ["a pass is final", jobs(1), LIMITS, 1.3, [6], "pass"],
    ["a block is final", withCase(2), LIMITS, 1, [6], "block"],
    ["a no read, and then a pass", first, LIMITS, 1, [6, 12], "pass"],
    ["a no read, and then a block", first, LIMITS, 1.3, [6, 12], "block"],
    ["a no read, and then a no read", first, LIMITS, loud, [6, 12], "no read"],
    ["a no read that more rounds cannot decide", first, { "100": 1.1 }, 1, [6], "no read"],
  ] as const)("reads as readTwice of the shared harness: %s", async (_, records, limits, later, rounds, outcome) => {
    const again = casesToReadAgain(tickRead(records, limits));
    expect([jobRounds(undefined), ...(again.length > 0 ? [jobRounds(again)] : [])]).toEqual(rounds);
    const home: number[] = [];
    // The second call gives only the read of the gate over the two sets of records. The harness decides if the call comes.
    const read = (count: number, one: ReturnType<typeof tickRead> | undefined) => (home.push(count), one === undefined ? tickRead(records, limits) : tickReadTwice(records, second(later), limits));
    const twice = await readTwice(read, { rounds: ROUNDS, outcomeOf: (one) => one.outcome, canDecide: (one) => casesToReadAgain(one).length > 0 });
    expect(home).toEqual(rounds);
    expect(twice.read.outcome).toBe(outcome);
    // The gate gets the records of a second job only after a no read, but it also keeps a pass and a block with them.
    expect(tickReadTwice(records, second(later), limits).outcome).toBe(outcome);
  });

  it("names no case after a pass, after a block, and when more rounds cannot decide", () => {
    expect(casesToReadAgain(tickRead(jobs(1), LIMITS))).toEqual([]);
    // The slow case is in another group than the loud case, and then in the same group.
    for (const slow of [caseId(10, "fifo"), caseId(100, "fair-share")]) {
      const blocked = first.map((own) => ({ ...own, candidate: own.candidate.map((record) => (record.case === slow ? { ...record, b: record.a * 2 } : record)) }));
      expect(tickRead(blocked, LIMITS).outcome, slow).toBe("block");
      expect(casesToReadAgain(tickRead(blocked, LIMITS)), slow).toEqual([]);
      expect(tickReadTwice(blocked, second(1), LIMITS).outcome, slow).toBe("block");
    }
    expect(casesToReadAgain(tickRead(first, { "100": 1.1 }))).toEqual([]);
    expect(casesToReadAgain(tickRead([], LIMITS))).toEqual([]);
  });

  it("names each case of a group when one job decides the opposite of the pool", () => {
    // Four quiet jobs and one slow job: the pool is in the limit, and the slow job alone is above it.
    const opposed = jobs(1).map((own, k) => (k === 4 ? { ...job(k, 1.3), aa: own.aa } : own));
    const read = tickRead(opposed, LIMITS);
    expect(read.outcome).toBe("no read");
    expect(new Set(casesToReadAgain(read))).toEqual(new Set([10, 100].flatMap((rung) => POLICY_NAMES.map((policy) => caseId(rung, policy)))));
  });

  it("gives the outcome of the second read to an undecided case", () => {
    expect(tickReadTwice(first, second(1), LIMITS).outcome).toBe("pass");
    expect(tickReadTwice(first, second(1.3), LIMITS).outcome).toBe("block");
    expect(tickReadTwice(first, second(loud), LIMITS).outcome).toBe("no read");
    const names = (read: ReturnType<typeof tickRead>): string[] => read.rungs.flatMap((rung) => rung.cases.map((item) => item.case)).sort();
    expect(names(tickReadTwice(first, second(1), LIMITS))).toEqual(names(tickRead(first, LIMITS)));
  });

  it("does not turn a block into a pass, and it does not change a pass", () => {
    expect(tickReadTwice(withCase(2), second(1), LIMITS).outcome).toBe("block");
    expect(tickReadTwice(jobs(1), second(2), LIMITS).outcome).toBe("pass");
  });

  it("does not read a second record of a case that the first read decided", () => {
    expect(tickReadTwice(first, second(1).map((own, k) => ({ ...own, candidate: [...own.candidate, ...second(2, [caseId(100, "fair-share")])[k]!.candidate] })), LIMITS).outcome).toBe("pass");
  });

  it("gives no read when a job or a case of the second read is absent", () => {
    expect(tickReadTwice(first, [], LIMITS).outcome).toBe("no read");
    expect(tickReadTwice(first, second(1).slice(1), LIMITS).outcome).toBe("no read");
    expect(tickReadTwice(first, second(1).map((own, k) => (k === 2 ? { ...own, candidate: [] } : own)), LIMITS).outcome).toBe("no read");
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
