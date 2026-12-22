/**
 * The read of the determinism gate of the engine. It is a pure function of the hashes of the child processes.
 *
 * Each case runs in fresh processes. The case `lease-log` replays the recorded logs of the lease broker, and its picks
 * are the recorded grants. The case `load/<policy>` does one tick of the policy on a seeded load.
 */
import { sameResult, type CaseRead } from "@mark1russell7/rigor-bench";
import { canonicalJson, fnv1a32 } from "@mark1russell7/rigor-generators";
import { POLICIES, tick, type JobPick } from "../src/index.ts";
import { replay } from "../src/replay.ts";
import { LEASE_LOGS, LOG_START, logEvents, logState } from "../test/lease-log.ts";
import { LOAD_NOW, tickLoad } from "./tick-loads.ts";

/** The case of the recorded logs. */
export const LOG_CASE = "lease-log";

/** The count of the ready jobs of each load case. */
const LOAD_READY = 100;

/** The cases of the gate: the recorded logs, and one tick of each policy of the registry. */
export const REPLAY_CASES: readonly string[] = [LOG_CASE, ...[...POLICIES.keys()].map((kind) => `load/${kind}`)];

/** The result of one child process. */
export interface ReplayRun {
  readonly case: string;
  /** The hash of the result of the child. It is absent when the child printed no hash. */
  readonly hash?: string;
}

/** The read of the gate. A `no read` is not a pass. */
export interface ReplayRead {
  readonly outcome: "pass" | "block" | "no read";
  readonly cases: readonly CaseRead[];
}

/** This function gives the short hash of a value from its canonical JSON text. */
function hashOf(value: unknown): string {
  return fnv1a32(canonicalJson(value)).toString(16);
}

/** This function gives the hash of the recorded grants of the logs. */
export function recordedHash(): string {
  return hashOf(LEASE_LOGS.map((log) => log.grants));
}

/**
 * This function gives the hash of the result of one case.
 *
 * @throws RangeError when the case is not in the list `REPLAY_CASES`
 */
export function replayHash(name: string): string {
  if (name === LOG_CASE) {
    const grant = (pick: JobPick): readonly [number, string] => [(pick.at - LOG_START) / 1000, pick.job];
    return hashOf(LEASE_LOGS.map((log) => replay(logState(log), { kind: "lease-queue" }, logEvents(log)).picks.map(grant)));
  }
  const kind = name.replace(/^load\//, "");
  if (!REPLAY_CASES.includes(name)) throw new RangeError(`The case ${name} is not a case of the gate.`);
  return hashOf(tick(tickLoad(LOAD_READY), { kind }, LOAD_NOW));
}

/**
 * This function gives the read of the gate over the child processes.
 *
 * - A case blocks when two processes give different hashes.
 * - The case of the logs also blocks when its hash is not the hash of the recorded grants.
 * - A case with fewer than two processes, or with a process that has no hash, gives no read.
 *
 * @param runs - The result of each child process.
 * @param recorded - The hash of the recorded grants.
 */
export function replayRead(runs: readonly ReplayRun[], recorded: string): ReplayRead {
  const cases = REPLAY_CASES.map((name): CaseRead => {
    const [first, ...others] = runs.filter((run) => run.case === name).map((run) => run.hash);
    if (first === undefined || others.length === 0 || others.includes(undefined)) return { case: name, outcome: "no read" };
    const same = others.every((hash) => hash !== undefined && sameResult("two runs", first, hash) === true);
    return { case: name, outcome: same && (name !== LOG_CASE || first === recorded) ? "within" : "beyond" };
  });
  const outcome = cases.some((item) => item.outcome === "beyond") ? "block" : cases.every((item) => item.outcome === "within") ? "pass" : "no read";
  return { outcome, cases };
}
