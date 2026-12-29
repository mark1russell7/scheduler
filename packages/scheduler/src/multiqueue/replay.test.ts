import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { multiqueueOrder, multiqueueReplay, type HistoryJob, type MultiqueueReplayInput, type OpenWindow } from "./index.ts";

const ALWAYS: readonly OpenWindow[] = [{ from: 0, until: null, since: 0 }];
const job = (ref: string, queue: string, rest: Partial<HistoryJob> = {}): HistoryJob => ({ ref, queue, priority: 2, repo: null, open: ALWAYS, runMs: 1000, ...rest });
const starts = (...times: number[]): MultiqueueReplayInput["starts"] => times.map((at) => ({ at, worker: "w1" }));
const history = (rest: Partial<MultiqueueReplayInput>): MultiqueueReplayInput => ({
  queues: [{ id: "a", share: 1 }, { id: "b", share: 1 }],
  spill: null,
  jobs: [],
  starts: [],
  agingMs: 0,
  servedMs: 0,
  ...rest,
});
const refs = (input: MultiqueueReplayInput): string[] => multiqueueReplay(input).picks.map((pick) => pick.ref);

const windowArb: fc.Arbitrary<OpenWindow> = fc
  .record({ from: fc.integer({ min: 0, max: 60 }), length: fc.option(fc.integer({ min: 1, max: 60 })), wait: fc.integer({ min: 0, max: 40 }) })
  .map(({ from, length, wait }) => ({ from, until: length === null ? null : from + length, since: from - wait }));
const queueArb = fc.constantFrom("a", "b", "c", "no-queue");
const repoArb = fc.option(fc.constantFrom("r1", "r2"));
const historyArb: fc.Arbitrary<MultiqueueReplayInput> = fc.record({
  queues: fc.tuple(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 1, max: 4 }), fc.boolean()).map(([a, b, first]) => [{ id: "a", share: a }, { id: "b", share: b }, { id: "c", share: 1, first }]),
  spill: fc.constantFrom(null, "a", "c"),
  jobs: fc
    .array(fc.record({ queue: queueArb, priority: fc.integer({ min: 0, max: 3 }), repo: repoArb, open: fc.array(windowArb, { maxLength: 2 }), runMs: fc.integer({ min: 0, max: 50 }) }), { maxLength: 14 })
    .map((jobs) => jobs.map((each, index) => ({ ref: `j${index}`, ...each }))),
  starts: fc
    .array(fc.record({ at: fc.integer({ min: 0, max: 120 }), worker: fc.constantFrom("w1", "w2") }), { maxLength: 12 })
    .map((list) => list.sort((x, y) => x.at - y.at)),
  running: fc.array(fc.record({ queue: queueArb, end: fc.integer({ min: 0, max: 80 }) }), { maxLength: 4 }),
  agingMs: fc.constantFrom(0, 30),
  servedMs: fc.constantFrom(0, 25, 100),
  overdue: fc.constantFrom(undefined, { afterMs: 20, maxPriority: 1 }, [{ afterMs: 0, maxPriority: 0 }, { afterMs: 30, maxPriority: 2 }]),
});

describe("the replay of a pick history", () => {
  it("gives one pick of the policy for each start, with the claims of the runs that go on", () => {
    const jobs = [job("a/1", "a"), job("a/2", "a"), job("a/3", "a"), job("b/1", "b")];
    // The two runs of `b` from before the history are claims, so the first two picks go to `a`.
    expect(refs(history({ jobs, starts: starts(0, 1, 2), running: [{ queue: "b", end: 500 }, { queue: "b", end: 500 }] }))).toEqual(["a/1", "a/2", "a/3"]);
    expect(refs(history({ jobs, starts: starts(0, 1, 2) }))).toEqual(["a/1", "b/1", "a/2"]);
  });

  it("frees the claim of a run at its end, and counts the ended pick for the window of the service", () => {
    const jobs = [job("a/1", "a", { runMs: 10 }), job("a/2", "a"), job("b/1", "b")];
    // At 10 the run of `a/1` ended. With no window of the service, the two queues are equal and the first queue gets the pick.
    expect(refs(history({ jobs, starts: starts(0, 10) }))).toEqual(["a/1", "a/2"]);
    expect(refs(history({ jobs, starts: starts(0, 9) }))).toEqual(["a/1", "b/1"]);
    expect(refs(history({ jobs, starts: starts(0, 10), servedMs: 1 }))).toEqual(["a/1", "b/1"]);
    // A pick that ended exactly one window ago does not count.
    expect(refs(history({ jobs, starts: starts(0, 15), servedMs: 5 }))).toEqual(["a/1", "a/2"]);
  });

  it("does not count an ended run from before the history as a served pick", () => {
    const jobs = [job("a/1", "a"), job("b/1", "b")];
    expect(refs(history({ jobs, starts: starts(10), running: [{ queue: "a", end: 5 }], servedMs: 100 }))).toEqual(["a/1"]);
  });

  it("takes a job only in its windows, and gives the wait of the window", () => {
    const open = [{ from: 10, until: 20, since: 4 }, { from: 30, until: null, since: 25 }];
    const at = (time: number): unknown => multiqueueReplay(history({ jobs: [job("a/1", "a", { open })], starts: starts(time) })).picks[0]?.waitMs;
    expect([9, 10, 19, 20, 29, 30].map(at)).toEqual([undefined, 6, 15, undefined, undefined, 5]);
  });

  it("names the starts with no open job, and it picks a job one time", () => {
    const { picks, idle } = multiqueueReplay(history({ jobs: [job("a/1", "a", { runMs: 0 }), job("x/1", "no-queue")], starts: starts(0, 5, 6) }));
    expect(picks).toEqual([{ start: 0, at: 0, worker: "w1", ref: "a/1", queue: "a", waitMs: 0, tier: "share", switched: false }]);
    expect(idle).toEqual([1, 2]);
  });

  it("keeps the last known repository of each worker warm, and marks a switch", () => {
    const jobs = [job("1", "a", { repo: "r1", priority: 0 }), job("2", "a", { repo: "r2", priority: 1 }), job("3", "a"), job("4", "a", { repo: "r2" }), job("5", "a", { repo: "r1" })];
    const list = [{ at: 0, worker: "w1" }, { at: 1, worker: "w2" }, { at: 2, worker: "w1" }, { at: 3, worker: "w1" }, { at: 4, worker: "w1" }];
    const { picks } = multiqueueReplay(history({ jobs, starts: list }));
    // At 2 the job 5 has the warm repository of w1. The job 3 has no repository, so it is no switch. The job 4 is a switch.
    expect(picks.map(({ worker, ref, switched }) => [worker, ref, switched])).toEqual([["w1", "1", false], ["w2", "2", false], ["w1", "5", false], ["w1", "3", false], ["w1", "4", true]]);
  });

  it("gives the rule of each pick", () => {
    const jobs = [job("a/1", "a"), job("b/1", "b", { priority: 0 })];
    const { picks } = multiqueueReplay(history({ jobs, starts: starts(50, 51), overdue: { afterMs: 50, maxPriority: 0 } }));
    expect(picks.map(({ ref, tier }) => [ref, tier])).toEqual([["b/1", "overdue"], ["a/1", "share"]]);
  });

  it("gives each pick that the flat multiqueue gives on the facts of that time", async () => {
    let count = 0;
    await fc.assert(
      fc.property(historyArb, (input) => {
        const { picks, idle } = multiqueueReplay(input);
        expect([...picks.map((pick) => pick.start), ...idle].sort((x, y) => x - y)).toEqual(input.starts.map((_, index) => index));
        const byRef = new Map(input.jobs.map((each) => [each.ref, each]));
        input.starts.forEach(({ at, worker }, start) => {
          // The facts of this start, from the picks before it only.
          const before = picks.filter((pick) => pick.start < start).map((pick) => ({ ...pick, end: pick.at + (byRef.get(pick.ref)?.runMs ?? 0), repo: byRef.get(pick.ref)?.repo ?? null }));
          const tally = (queues: readonly string[]): Record<string, number> => Object.fromEntries([...new Set(queues)].map((id) => [id, queues.filter((queue) => queue === id).length]));
          const warm = before.filter((pick) => pick.worker === worker).flatMap(({ repo }) => (repo === null ? [] : [repo])).at(-1);
          const candidates = input.jobs.flatMap(({ ref, queue, priority, repo, open }) => {
            const window = before.some((pick) => pick.ref === ref) ? undefined : open.find(({ from, until }) => at >= from && at < (until ?? Number.POSITIVE_INFINITY));
            return window === undefined ? [] : [{ ref, queue, priority, repo, since: window.since }];
          });
          const [expected] = multiqueueOrder(
            {
              queues: input.queues,
              spill: input.spill,
              candidates,
              claims: tally([...(input.running ?? []), ...before].filter((run) => run.end > at).map((run) => run.queue)),
              served: tally(before.filter((run) => run.end <= at && run.end > at - input.servedMs).map((run) => run.queue)),
              warm: warm === undefined ? [] : [warm],
              now: at,
              agingMs: input.agingMs,
              overdue: input.overdue,
            },
            1,
          );
          const pick = picks.find((each) => each.start === start);
          expect(pick && { ref: pick.ref, tier: pick.tier, waitMs: pick.waitMs }).toEqual(expected && { ref: expected.candidate.ref, tier: expected.tier, waitMs: at - expected.candidate.since });
          count += Number(pick !== undefined);
        });
      }),
      { seed: seedOf("multiqueue replay: equal to the flat multiqueue"), numRuns: 400 },
    );
    expect(count).toBeGreaterThan(500);
  });

  it("refuses queues and a history with a problem, and names each problem", () => {
    const refused = (rest: Partial<MultiqueueReplayInput>): string => {
      try {
        multiqueueReplay(history(rest));
      } catch (error) {
        expect(error).toBeInstanceOf(RangeError);
        return (error as RangeError).message;
      }
      return "";
    };
    expect(refused({ spill: "z", jobs: [job("a/1", "a"), job("a/1", "a", { runMs: -1 })] })).toBe(
      "The spill queue z is not in the list of queues. The job a/1 is in the list two times. The job a/1 needs a run length of 0 or more.",
    );
    expect(refused({ starts: starts(5, 4) })).toBe("The start 1 is before the start 0.");
    expect(refused({ starts: starts(Number.NaN) })).toBe("The start 0 needs a time.");
    expect(refused({ running: [{ queue: "a", end: Number.NaN }] })).toBe("A run that goes on needs an end.");
    expect(refused({ servedMs: Number.NaN })).toBe("The window of the service needs a length of 0 or more.");
    expect(refused({ starts: starts(5, 5) })).toBe("");
  });
});
