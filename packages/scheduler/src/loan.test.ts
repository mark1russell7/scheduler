/**
 * The loans of the tick: a job starts in the room that the running jobs hold and do not use, and the tick takes the room back.
 */
import { describe, expect, it } from "vitest";
import { deepFreeze } from "../test/support.ts";
import { explain } from "./explain.ts";
import { forwardRun } from "./forward.ts";
import { emptyState, stateProblems, type Job, type QueueTree, type RunningJob, type SchedulerState } from "./model.ts";
import { policyTerm, resolveTerm } from "./hybrid.ts";
import { planPicks, recordTick } from "./picks.ts";
import { POLICIES } from "./policies.ts";
import { policyRegistry, type PolicyDefinition, type PolicySpec } from "./policy.ts";
import { applyEvent, replay, type SchedulerEvent } from "./replay.ts";
import { policyTable } from "./table.ts";
import { tick, tickWith, type TickResult } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const ONE: QueueTree = { queues: [{ id: "q", share: 1 }], spill: null };

/** The lease queue with loans of at most five minutes. */
const LENDS: PolicySpec = { kind: "lease-queue", params: { loanMaxMs: 5 * MINUTE } };

const job = (id: string, room: number, extra: Partial<Job> = {}): Job => ({ id, queue: "q", size: MINUTE, needs: { memory: room }, deps: [], priority: 0, affinity: null, since: T, ...extra });
const run = (id: string, room: number, extra: Partial<Job> = {}): RunningJob => ({ job: job(id, room, { size: 60 * MINUTE, since: T - MINUTE, ...extra }), start: T - MINUTE });

/** A state of 10 units of memory. */
const state = (waiting: readonly Job[], running: readonly RunningJob[], lendable?: number): SchedulerState => ({
  ...emptyState(ONE, [{ id: "memory", capacity: 10 }]),
  waiting,
  running,
  ...(lendable === undefined ? {} : { lendable: { memory: lendable } }),
});

/** The owner holds 8 of the 10 units and uses 2 of them. The short job needs 4 units, so it borrows 2 units. */
const OWNER = run("owner", 8);
const SHORT = job("short", 4, { loanMs: 2 * MINUTE });
const LENT = state([SHORT], [OWNER], 6);

/** This function does one tick, and examines the state before it and after it. */
function step(before: SchedulerState, now: number = T, policy: PolicySpec = LENDS): TickResult {
  expect(stateProblems(before)).toEqual([]);
  const result = tick(deepFreeze(before), policy, now);
  expect(stateProblems(result.state)).toEqual([]);
  return result;
}

/**
 * This function gives the state in which the short job has its loan. Each test calls it for itself.
 * A constant here runs the tick while the file loads, and then each mutant of the tick starts all tests.
 */
const lending = (): SchedulerState => step(LENT).state;

const ids = (jobs: readonly { readonly id: string }[]): string[] => jobs.map((each) => each.id);

describe("the start of a loan", () => {
  it("starts a short job in the room that the owner does not use, and the loan has the part above the free room", () => {
    const { picks, state: after, loanEnds } = step(LENT);
    expect(picks).toEqual([{ tick: 0, at: T, job: "short", queue: "q", levels: [], loan: { memory: 2 } }]);
    expect(after.running.at(-1)).toEqual({ job: SHORT, start: T, loan: { amounts: { memory: 2 }, until: T + 2 * MINUTE } });
    expect(loanEnds).toBeUndefined();
  });

  it("gives no loan with the default of the param, and none to a job whose time is above the param", () => {
    expect(step(LENT, T, { kind: "lease-queue" }).picks).toEqual([]);
    expect(step(LENT, T, { kind: "lease-queue", params: { loanMaxMs: 2 * MINUTE - 1 } }).picks).toEqual([]);
  });

  it("gives no loan with no measure, with too small a measure or to a job with no time of a loan", () => {
    expect(step(state([SHORT], [OWNER])).picks).toEqual([]);
    expect(step(state([SHORT], [OWNER], 1)).picks).toEqual([]);
    expect(step(state([SHORT], [OWNER], 2)).picks).toHaveLength(1);
    expect(step(state([job("short", 4)], [OWNER], 6)).picks).toEqual([]);
  });

  it("does not lend the same room two times", () => {
    const more = job("t-more", 4, { loanMs: MINUTE });
    expect(step(state([SHORT, more], [OWNER], 6)).picks.map((pick) => [pick.job, pick.loan])).toEqual([["short", { memory: 2 }], ["t-more", { memory: 4 }]]);
    expect(step(state([SHORT, more], [OWNER], 5)).picks.map((pick) => pick.job)).toEqual(["short"]);
  });

  it("starts a job that fits with no loan", () => {
    expect(step(state([job("small", 2, { loanMs: MINUTE })], [OWNER], 6)).picks).toEqual([{ tick: 0, at: T, job: "small", queue: "q", levels: [] }]);
  });

  it("gives no loan to a job above the capacity, to a job of a group and to a job inside a borrower", () => {
    expect(step(state([job("large", 11, { loanMs: MINUTE })], [OWNER], 100)).picks).toEqual([]);
    const group = ["g1", "g2"].map((id) => job(id, 2, { loanMs: MINUTE, group: "g" }));
    expect(step(state(group, [OWNER], 6)).picks).toEqual([]);
    const borrower: RunningJob = { job: SHORT, start: T, loan: { amounts: { memory: 2 }, until: T + 2 * MINUTE } };
    const inner = job("inner", 1, { parent: "short", loanMs: MINUTE });
    expect(step(state([inner], [OWNER, borrower], 6)).picks).toEqual([]);
  });

  it("does not delay the first job of the queue", () => {
    const head = job("head", 9, { since: T - 5 * MINUTE });
    const owner = { ...OWNER, job: { ...OWNER.job, size: 2 * MINUTE } };
    // The hold of the first job starts at the end of the owner, one minute from now.
    expect(step(state([head, job("late", 4, { loanMs: 2 * MINUTE, size: 2 * MINUTE })], [owner], 6)).picks).toEqual([]);
    expect(step(state([head, job("soon", 4, { loanMs: MINUTE, size: 2 * MINUTE })], [owner], 6)).picks.map((pick) => pick.job)).toEqual(["soon"]);
  });

  it("refuses a loan of a policy that is not good", () => {
    const lend = (memory: number, id = "short"): PolicyDefinition => ({ kind: "lend", params: [], next: (view) => (view.running.length > 1 ? null : { job: id, loan: { memory } }) });
    const with_ = (definition: PolicyDefinition, before: SchedulerState = LENT) => () => tick(before, { kind: "lend" }, T, policyRegistry([definition]));
    // The loan has at least the part above the free room, and at most the draw.
    expect(with_(lend(1))).toThrow(new RangeError("The policy lend chose the job short with a loan of 1 of memory, which is not a good loan."));
    expect(with_(lend(5))).toThrow(RangeError);
    expect(with_(lend(Number.NaN))).toThrow(RangeError);
    expect(with_(lend(4), state([SHORT], [OWNER], 3))).toThrow(RangeError);
    expect(with_(lend(4))().state.running.at(-1)?.loan?.amounts).toEqual({ memory: 4 });
    // A job that can start with no loan is not in the list of the loans.
    expect(with_(lend(1), state([job("short", 1, { loanMs: MINUTE })], [OWNER], 6))).toThrow("which cannot start now with a loan.");
  });
});

describe("the end of a loan", () => {
  const END = T + 2 * MINUTE;

  it("does not end before its time while the owner does not use the room", () => {
    const { state: after, loanEnds } = step(lending(), END - 1);
    expect(loanEnds).toBeUndefined();
    expect(after.running).toEqual(lending().running);
  });

  it("returns when the job fits in its own room, and the job runs on", () => {
    const free = applyEvent(lending(), { type: "end", at: END, job: "owner" });
    const { state: after, loanEnds } = step(free, END);
    expect(loanEnds).toEqual([{ tick: 1, at: END, job: "short", queue: "q", end: "returned", afterPicks: 0 }]);
    expect(after.running).toEqual([{ job: SHORT, start: T }]);
    expect(after.waiting).toEqual([]);
  });

  it("expires when the job does not fit, and the job waits again with no second loan", () => {
    const { state: after, picks, loanEnds } = step(lending(), END);
    expect(loanEnds).toEqual([{ tick: 1, at: END, job: "short", queue: "q", end: "expired", afterPicks: 0 }]);
    // The room to lend is there, and the job gets no loan again.
    expect(after.lendable).toEqual({ memory: 6 });
    expect(picks).toEqual([]);
    const { loanMs: _, ...rest } = SHORT;
    expect(after.waiting).toEqual([{ ...rest, since: END }]);
    expect(after.running).toEqual([OWNER]);
    expect(after.ended).toEqual([{ id: "short", queue: "q", start: T, end: END, done: false }]);
  });

  it("expires when the job fits but no safe order stays with it", () => {
    // The tree a can take 4 units of memory again, and it holds 1 of the 2 cores. The tree b needs the 2 cores to end. The borrower inside b holds 1 unit of memory.
    // With the borrower in its own room, a waits for memory and b waits for a core, and no end frees them.
    const resources = [{ id: "memory", capacity: 4 }, { id: "cores", capacity: 2 }];
    const a = run("a", 0, { needs: { cores: 1 }, claim: { memory: 4, cores: 1 } });
    const b = (cores: number): RunningJob => run("b", 0, { needs: {}, claim: { memory: 1, cores } });
    const inner: RunningJob = { job: job("inner", 1, { parent: "b", loanMs: MINUTE }), start: T - MINUTE, loan: { amounts: { memory: 1 }, until: T } };
    const before = (cores: number): SchedulerState => ({ ...state([], [a, b(cores), inner], 0), resources });
    expect(step(before(2)).loanEnds?.map((end) => end.end)).toEqual(["expired"]);
    expect(step(before(1)).loanEnds?.map((end) => end.end)).toEqual(["returned"]);
  });

  it("ends early when the owner uses the room", () => {
    const at = T + MINUTE;
    const less = applyEvent(lending(), { type: "lendable", at, amounts: { memory: 1 } });
    expect(step(applyEvent(lending(), { type: "lendable", at, amounts: { memory: 2 } }), at).loanEnds).toBeUndefined();
    const { state: after, loanEnds } = step(less, at);
    expect(loanEnds?.map((end) => [end.job, end.end, end.at])).toEqual([["short", "early", at]]);
    expect(ids(after.waiting)).toEqual(["short"]);
  });

  it("ends early in the tick that starts a job inside the owner, after the pick", () => {
    const inner = job("inner", 7, { parent: "owner", since: T + MINUTE });
    const { picks, state: after, loanEnds } = step({ ...lending(), waiting: [inner] }, T + MINUTE);
    expect(picks.map((pick) => pick.job)).toEqual(["inner"]);
    expect(after.lendable).toEqual({ memory: 0 });
    expect(loanEnds?.map((end) => [end.job, end.end, end.afterPicks])).toEqual([["short", "early", 1]]);
  });

  it("frees its room for the queue of the same tick", () => {
    const small = job("small", 2, { since: T + MINUTE });
    const { picks, loanEnds } = step({ ...lending(), waiting: [small] }, END);
    expect(loanEnds).toHaveLength(1);
    expect(picks.map((pick) => pick.job)).toEqual(["small"]);
    expect(step({ ...lending(), waiting: [small] }, END - 1).picks).toEqual([]);
  });

  it("lowers the room to lend by the room of a job that ends", () => {
    const other = run("other", 1);
    const before = { ...lending(), running: [...lending().running, other] };
    expect(applyEvent(before, { type: "end", at: T, job: "other" }).lendable).toEqual({ memory: 5 });
    expect(applyEvent(before, { type: "requeue", at: T, job: "owner" }).lendable).toEqual({ memory: 0 });
    // A borrower is not in the measure.
    expect(applyEvent(before, { type: "end", at: T, job: "short" }).lendable).toEqual({ memory: 6 });
  });

  it("gives one loan at most to a job, so a queue of borrowers has an end", () => {
    let current = LENT;
    let given = 0;
    for (let minute = 0; minute < 30; minute += 1) {
      const result = step(current, T + minute * MINUTE);
      given += result.picks.filter((pick) => pick.loan !== undefined).length;
      current = applyEvent(result.state, { type: "lendable", at: T + minute * MINUTE, amounts: { memory: 6 } });
    }
    expect(given).toBe(1);
  });
});

describe("the queries of a state with loans", () => {
  it("replays the loans from the events, with their ends in the result", () => {
    const events: SchedulerEvent[] = [
      { type: "submit", at: T, job: OWNER.job },
      { type: "tick", at: T },
      { type: "lendable", at: T + 1, amounts: { memory: 6 } },
      { type: "submit", at: T + 1, job: SHORT },
      { type: "tick", at: T + 1 },
      { type: "tick", at: T + 3 * MINUTE },
    ];
    const result = replay(state([], []), LENDS, events);
    expect(result.picks.map((pick) => [pick.job, pick.loan])).toEqual([["owner", undefined], ["short", { memory: 2 }]]);
    expect(result.loanEnds?.map((end) => [end.tick, end.job, end.end])).toEqual([[2, "short", "expired"]]);
    expect(replay(state([], []), LENDS, structuredClone(events))).toEqual(result);
    expect(() => replay(state([], []), LENDS, [{ type: "lendable", at: T, amounts: { disk: 1 } }])).toThrow("The room to lend names the unknown resource disk.");
    expect(() => replay(state([], []), LENDS, [{ type: "lendable", at: T, amounts: { memory: -1 } }])).toThrow(RangeError);
  });

  it("explains that a job inside a borrower waits for the end of the loan, and gives no stuck job", () => {
    const before = { ...lending(), waiting: [job("inner", 1, { parent: "short" })] };
    const answer = explain(before, T);
    expect(answer.waits.map((each) => [each.job, each.reasons])).toEqual([["inner", expect.arrayContaining([{ kind: "loan", job: "short" }])]]);
    expect(answer.stuck).toEqual([]);
    expect(answer.cycles).toEqual([]);
  });

  it("records the loan of a pick, and the reason of a job inside a borrower", () => {
    const [record] = recordTick(LENT, LENDS, T).records;
    expect(record).toMatchObject({ job: "short", loan: { memory: 2 }, rule: { choices: 1 } });
    // Two jobs could borrow, so the policy had two choices.
    const [first] = recordTick({ ...LENT, waiting: [SHORT, { ...SHORT, id: "second" }] }, LENDS, T).records;
    expect(first?.rule.choices).toBe(2);
    const inner = job("inner", 1, { parent: "short", since: T - MINUTE });
    const next = { ...lending(), resources: [{ id: "memory", capacity: 13 }], waiting: [inner, job("other", 1)] };
    const [other] = recordTick(next, LENDS, T).records;
    expect(other?.job).toBe("other");
    expect(other?.passed).toEqual([{ job: "inner", queue: "q", since: T - MINUTE, reasons: [{ kind: "loan", job: "short" }] }]);
  });

  it("runs the loans forward: a stopped job starts again after the owner", () => {
    const input = { state: { ...LENT, waiting: [{ ...SHORT, size: 3 * MINUTE }] }, policy: LENDS, start: T, horizonMs: 100 * MINUTE, unitMs: 1 };
    const result = forwardRun(input);
    const ownerEnd = result.ends["owner"] ?? 0;
    expect(result.stopped).toEqual([{ job: "short", queue: "q", lane: null, start: T, end: T + 2 * MINUTE }]);
    expect(result.loanEnds?.map((end) => end.end)).toEqual(["expired"]);
    expect(result.picks.map((pick) => [pick.rank, pick.job, pick.start])).toEqual([[1, "short", ownerEnd]]);
    expect(planPicks(input).picks.map((pick) => [pick.job, pick.at])).toEqual([["short", ownerEnd]]);
  });

  it("runs the loans forward: a job that ends inside its loan has no stop, and one that fits runs on", () => {
    const input = { state: LENT, policy: LENDS, start: T, horizonMs: 100 * MINUTE, unitMs: 1 };
    const result = forwardRun(input);
    expect(result.stopped).toBeUndefined();
    expect(result.picks.map((pick) => [pick.job, pick.end, pick.loan])).toEqual([["short", T + MINUTE, { memory: 2 }]]);
    const fits = forwardRun({ ...input, state: { ...LENT, waiting: [{ ...SHORT, size: 3 * MINUTE }] }, ends: { owner: T + MINUTE } });
    expect(fits.stopped).toBeUndefined();
    expect(fits.loanEnds?.map((end) => end.end)).toEqual(["returned"]);
    expect(fits.picks.map((pick) => [pick.job, pick.end])).toEqual([["short", T + 3 * MINUTE]]);
  });

  it("passes the loan of a part of a hybrid through", () => {
    const tree: QueueTree = { queues: [{ id: "q", share: 1 }, { id: "r", share: 1 }], spill: null };
    const lends = policyTerm(LENDS);
    const longer = policyTerm({ ...LENDS, params: { ...LENDS.params, openHold: "claim" } });
    const first = policyTerm({ kind: "fifo" });
    const pair = { ...LENT, tree, waiting: [SHORT, job("other", 5, { queue: "r" })] };
    for (const term of [
      { combinator: "sequence", args: [lends, longer] },
      { combinator: "portfolio", args: [lends, longer, first], spec: { pick: "vote" } },
    ]) {
      const { picks } = tickWith(pair, resolveTerm(term), T);
      expect([term.combinator, picks.map((pick) => [pick.job, pick.loan])]).toEqual([term.combinator, [["short", { memory: 2 }]]]);
    }
  });

  it("counts the use of a stopped run in the table of the policies", () => {
    const input = { state: { ...LENT, waiting: [{ ...SHORT, size: 3 * MINUTE }], running: [{ ...OWNER, start: T }] }, start: T, horizonMs: 10 * MINUTE, unitMs: 1 };
    const [row, without] = policyTable(input, [LENDS, { kind: "lease-queue" }]);
    // The stopped run held 4 of the 10 units for 2 of the 10 minutes.
    expect((row?.use["memory"] ?? 0) - (without?.use["memory"] ?? 0)).toBeCloseTo(0.08, 9);
  });

  it("keeps the picks of each other policy, which gives no loan", () => {
    for (const kind of POLICIES.keys()) {
      if (kind === "lease-queue") continue;
      const with_ = step(LENT, T, { kind });
      const { loanMs: _, ...plain } = SHORT;
      expect(with_.picks).toEqual(step(state([plain], [OWNER]), T, { kind }).picks);
    }
  });
});

describe("the problems of a state with loans", () => {
  const borrower = (extra: object = {}): SchedulerState => ({ ...LENT, waiting: [], running: [OWNER, { job: SHORT, start: T, loan: { amounts: { memory: 2 }, until: T, ...extra } }] });

  it("names each bad field", () => {
    expect(stateProblems(borrower())).toEqual([]);
    expect(stateProblems(borrower({ amounts: { disk: 2 } }))).toEqual(["The loan of the job short names the unknown resource disk."]);
    expect(stateProblems(borrower({ until: Number.NaN }))).toEqual(["The loan of the job short has an end that is not a finite number."]);
    expect(stateProblems({ ...LENT, running: [{ ...OWNER, loan: 3 as never }] })).toEqual(["The job owner has a loan that is not a record."]);
    expect(stateProblems({ ...LENT, lendable: { memory: -1 } })).toEqual(["The room to lend has an amount of memory that is not a finite number of 0 or more."]);
    expect(stateProblems({ ...LENT, lendable: 4 as never })).toEqual(["The room to lend is not a record of amounts."]);
    expect(stateProblems(state([job("j", 1, { loanMs: 0 })], []))).toEqual(["The job j has a time of a loan that is not a finite number above 0."]);
    const inner = { job: job("inner", 1, { parent: "short" }), start: T };
    expect(stateProblems({ ...borrower(), running: [...borrower().running, inner] })).toEqual(["The job short has a loan, but the jobs inner run inside it."]);
  });
});
