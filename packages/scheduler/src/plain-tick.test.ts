/**
 * The plain tick: a tick of a queue with no loan, no reserve and no room to lend. It gives the picks of the engine before these rules,
 * and it does no work for them.
 */
import { readFileSync } from "node:fs";
import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PLAIN_CASES, PLAIN_NOW, PLAIN_SEED, plainCase, plainRecord, plainState, type PlainGolden } from "../test/plain-inputs.ts";
import { stateProblems, type Job, type RunningJob, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { capacityOf, extrasOf, NO_EXTRAS, roomOf } from "./room.ts";
import { startGate, tick } from "./tick.ts";

/**
 * The picks of the last engine that had no loans and no reserves. That engine made the record, so do not make it again from this package.
 * A pick that changes is a breaking change of a policy. Its changeset tells why.
 */
const GOLDEN = JSON.parse(readFileSync(new URL("../test/plain-tick-golden.json", import.meta.url), "utf8")) as PlainGolden;

const stateArb = fc.record({ seed: fc.nat(2 ** 30), waiting: fc.integer({ min: 0, max: 12 }), running: fc.integer({ min: 0, max: 6 }) }).map(plainState);

/**
 * This function gives a state whose loans and reserves have no effect: there is no room to lend, and each reserve is empty.
 * A job that has a nested job or a claim keeps its form, because a reserve can take such a job out of the safe order.
 */
function withEmptyExtras(state: SchedulerState): SchedulerState {
  const parents = new Set(state.waiting.map((job) => job.parent));
  const extra = (job: Job): Job => (job.parent !== undefined || job.claim !== undefined || parents.has(job.id) ? job : { ...job, reserve: {}, loanMs: 60_000 });
  return { ...state, waiting: state.waiting.map(extra), running: state.running.map((run) => ({ ...run, job: extra(run.job) })), lendable: { mem: 0, cpu: 0 } };
}

describe("the picks of a plain tick", () => {
  it("has queues with nested jobs, claims, groups and reservations, and each queue is good", () => {
    const states = Array.from({ length: PLAIN_CASES }, (_, index) => plainCase(index));
    for (const state of states) expect(stateProblems(state)).toEqual([]);
    const jobs = states.flatMap((state) => state.waiting);
    for (const has of [(job: Job) => job.parent !== undefined, (job: Job) => job.claim !== undefined, (job: Job) => job.group !== undefined, (job: Job) => job.deps.length > 0]) {
      expect(jobs.filter(has).length).toBeGreaterThan(10);
    }
    expect(states.filter((state) => state.reservation !== undefined).length).toBeGreaterThan(10);
  });

  it.each(Object.keys(GOLDEN.policies))("are the recorded picks of the engine with no loans and no reserves: %s", (kind) => {
    expect(GOLDEN.seed).toBe(PLAIN_SEED);
    expect(plainRecord((state) => tick(state, { kind }, PLAIN_NOW))).toEqual(GOLDEN.policies[kind]);
  });

  it.each([...POLICIES.keys()])("are the picks of the same queue with empty reserves and no room to lend: %s", async (kind) => {
    await fc.assert(
      fc.property(stateArb, (state) => {
        const extras = withEmptyExtras(state);
        expect(stateProblems(extras)).toEqual([]);
        expect(tick(extras, { kind }, PLAIN_NOW).picks).toEqual(tick(state, { kind }, PLAIN_NOW).picks);
      }),
      { numRuns: 30, seed: seedOf(`plain tick ${kind}`) },
    );
  });
});

describe("the work of a plain tick", () => {
  it("has the same room when the rules of the reserves read the running jobs", async () => {
    await fc.assert(
      fc.property(stateArb, ({ resources, running }) => {
        const jobs = running.map((run) => run.job);
        const plain = roomOf(capacityOf(resources), jobs);
        expect(extrasOf(running)).toBe(NO_EXTRAS);
        expect(plain.extras).toBe(NO_EXTRAS);
        expect(plain.lasting.running).toBe(jobs);
        expect({ ...roomOf(capacityOf(resources), jobs, { borrowers: new Set(), reserves: true }), extras: NO_EXTRAS }).toEqual(plain);
      }),
      { numRuns: 100, seed: seedOf("plain room") },
    );
  });

  it("gives the extras of a list with a loan or a reserve", () => {
    const run = (id: string, more: Partial<RunningJob>, job: Partial<Job> = {}): RunningJob => ({ job: { id, queue: "a", size: 1, needs: { mem: 1 }, deps: [], priority: 0, affinity: null, since: 0, ...job }, start: 0, ...more });
    const lent = run("lent", { loan: { amounts: { mem: 1 }, until: 9 } });
    const forced = run("forced", {}, { reserve: { mem: 1 } });
    expect(extrasOf([run("a", {}), lent])).toEqual({ borrowers: new Set(["lent"]), reserves: false });
    expect(extrasOf([run("a", {}), forced])).toEqual({ borrowers: new Set(), reserves: true });
    expect(extrasOf([lent, forced])).toEqual({ borrowers: new Set(["lent"]), reserves: true });
    expect(roomOf({ mem: 4 }, [forced.job]).extras.reserves).toBe(true);
  });

  it("makes one room for each step, and reads the loans and the reserves one time", () => {
    const reads = { needs: 0, reserve: 0, loan: 0 };
    const base = plainState({ seed: 1, waiting: 0, running: 0 });
    const queued = (id: string): Job => ({ id, queue: "a", size: 1, needs: { mem: 1 }, deps: [], priority: 0, affinity: null, since: 0 });
    const { needs, ...rest } = queued("run");
    const watched = Object.defineProperties({ ...rest } as Job, {
      needs: { enumerable: true, get: () => ((reads.needs += 1), needs) },
      reserve: { enumerable: true, get: () => ((reads.reserve += 1), undefined) },
    });
    const run = Object.defineProperties({ job: watched, start: 0 } as RunningJob, { loan: { enumerable: true, get: () => ((reads.loan += 1), undefined) } });
    const state: SchedulerState = { ...base, resources: [{ id: "mem", capacity: 9 }], waiting: Array.from({ length: 12 }, (_, k) => queued(`job/${k}`)), running: [run] };
    const { picks } = tick(state, { kind: "fifo" }, PLAIN_NOW);
    expect(picks).toHaveLength(8);
    // The gate has one room for each pick, and one more room for the step with no ready job.
    const rooms = picks.length + 1;
    expect(reads.needs).toBe(rooms);
    // Each room puts the reserve of a top job in its tree. The rules read the reserve one more time for the tick.
    expect(reads.reserve).toBe(rooms + 1);
    // The tick reads the loan at its start, for its rules and at its end.
    expect(reads.loan).toBe(3);
  });

  it("reads the loans of the running jobs in a gate that gets no extras", () => {
    const state = plainState({ seed: 1, waiting: 0, running: 1 });
    const [run] = state.running;
    if (run === undefined) throw new Error("The state has no running job.");
    expect(startGate(state, [], [run], PLAIN_NOW).room.extras).toBe(NO_EXTRAS);
    const lent: RunningJob = { ...run, loan: { amounts: { mem: 1 }, until: PLAIN_NOW + 1 } };
    expect(startGate(state, [], [lent], PLAIN_NOW).room.extras.borrowers).toEqual(new Set([run.job.id]));
  });
});
