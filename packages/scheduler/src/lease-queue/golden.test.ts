/**
 * The recorded logs of a lease broker under the policy `lease-queue`: the replay gives the same grants as the broker.
 */
import { canonicalJson } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { LEASE_LOGS, LOG_START, logEvents, logState, type LeaseLog } from "../../test/lease-log.ts";
import { stateProblems } from "../model.ts";
import type { PolicySpec } from "../policy.ts";
import { replay } from "../replay.ts";

/** This function gives the grants of the replay of a log: the time in seconds and the id of each pick. */
const grantsOf = (log: LeaseLog, policy: PolicySpec = { kind: "lease-queue" }): (readonly [number, string])[] =>
  replay(logState(log), policy, logEvents(log)).picks.map((pick) => [(pick.at - LOG_START) / 1000, pick.job]);

/**
 * This function tells if a log has other grants under a policy. A job that got no grant in time cannot end,
 * so the replay then throws an error at the event of its end.
 */
function differs(log: LeaseLog, policy: PolicySpec): boolean {
  try {
    return canonicalJson(grantsOf(log, policy)) !== canonicalJson(log.grants);
  } catch (error) {
    if (error instanceof RangeError && error.message.includes("does not run")) return true;
    throw error;
  }
}

/** This function gives the count of the logs that have other grants under a policy. */
const different = (policy: PolicySpec): number => LEASE_LOGS.filter((log) => differs(log, policy)).length;

describe("the replay of the recorded logs of a lease broker", () => {
  it("has logs with many grants, and each request that got a grant got it one time", () => {
    expect(LEASE_LOGS).toHaveLength(42);
    expect(LEASE_LOGS.reduce((sum, log) => sum + log.grants.length, 0)).toBeGreaterThan(1000);
    for (const log of LEASE_LOGS) expect(new Set(log.grants.map(([, id]) => id)).size, log.name).toBe(log.grants.length);
  });

  it.each(LEASE_LOGS.map((log) => [log.name, log] as const))("gives the grants of the broker: %s", (_, log) => {
    expect(grantsOf(log)).toEqual(log.grants);
    expect(stateProblems(replay(logState(log), { kind: "lease-queue" }, logEvents(log)).state)).toEqual([]);
  });

  it("gives other grants for each other order of a queue", () => {
    for (const kind of ["fifo", "strict-priority", "backfill"]) expect(different({ kind }), kind).toBeGreaterThan(30);
  });

  it("gives other grants when a param changes, so the logs hold the rules of the broker", () => {
    // No log needs `backfillMs`. A test of the hold with no start holds it in `lease-queue.test.ts`.
    const changes: readonly (readonly [string, number])[] = [
      ["agingMs", 86_400_000],
      ["headWaitMs", 86_400_000],
      ["unknownWaitMs", 0],
      ["unknownWaitMs", 86_400_000],
      ["urgentMaxPriority", -1000],
    ];
    for (const [name, value] of changes) expect(LEASE_LOGS.some((log) => differs(log, { kind: "lease-queue", params: { [name]: value } })), name).toBe(true);
  });
});
