import { describe, expect, it } from "vitest";
import { GOLDEN, callHash, recordForm } from "../../test/golden-record.ts";
import { tickOrder } from "../../test/support.ts";
import {
  multiqueueOrder,
  multiqueuePick,
  multiqueueProblems,
  multiqueueTargets as targets,
  type MultiqueueCandidate as Candidate,
  type MultiqueueInput,
  type MultiqueuePick,
} from "./index.ts";

// A fixed time, so that no test reads the clock.
const NOW = Date.parse("2099-01-05T12:00:00Z");
const HOUR = 36e5;

const c = (ref: string, queue: string, extra: Partial<Candidate> = {}): Candidate => ({ ref, queue, priority: 2, repo: null, since: NOW - HOUR, ...extra });
const FOUR = [{ id: "a", share: 1 }, { id: "b", share: 1 }, { id: "c", share: 1 }, { id: "t", share: 1 }];
const input = (extra: Partial<MultiqueueInput>): MultiqueueInput => ({ queues: FOUR, spill: "t", candidates: [], claims: {}, warm: [], now: NOW, agingMs: 0, ...extra });

type Order = (input: MultiqueueInput, limit?: number) => MultiqueuePick[];
type PickOne = (input: MultiqueueInput) => MultiqueuePick | null;

/** The hashes of the inputs that the flat entry got in this file. */
const recorded = new Set<string>();

/** This function compares the picks of one call with the record of the first implementation of the policy. */
function expectRecorded(call: MultiqueueInput, limit: number, picks: readonly MultiqueuePick[]): void {
  const hash = callHash(call, limit);
  recorded.add(hash);
  expect(GOLDEN.ported[hash], `the record has no input with the hash ${hash}`).toBeDefined();
  expect(recordForm(picks)).toEqual(GOLDEN.ported[hash]);
}

/** The flat entry. Each call gives exactly the picks of the first implementation, in the same order. */
const flatOrder: Order = (call, limit = Number.POSITIVE_INFINITY) => {
  const picks = multiqueueOrder(call, limit);
  expectRecorded(call, limit, picks);
  return picks;
};
const flatPick: PickOne = (call) => {
  const pick = multiqueuePick(call);
  expectRecorded(call, 1, pick === null ? [] : [pick]);
  return pick;
};

/** The tick of the engine on the state of the same input. Each call gives exactly the picks of the flat entry, in the same order. */
const engineOrder: Order = (call, limit = Number.POSITIVE_INFINITY) => {
  const picks = tickOrder(call, limit);
  const flat = multiqueueOrder(call, limit);
  expect(recordForm(picks)).toEqual(recordForm(flat));
  expect(picks.map((pick) => pick.tier)).toEqual(flat.map((pick) => pick.tier));
  picks.forEach((pick, i) => expect(pick.candidate).toBe(flat[i]?.candidate));
  return picks;
};
const enginePick: PickOne = (call) => engineOrder(call, 1)[0] ?? null;

/** The cases of the policy that give picks. They run on the flat entry and on the tick of the engine. */
function pickCases(multiqueueOrder: Order, multiqueuePick: PickOne): void {
  it("does not let one long queue fill the top: with equal shares, the picks go round the queues", () => {
    const candidates = [...Array.from({ length: 40 }, (_, i) => c(`a/${i}`, "a")), c("b/1", "b"), c("c/1", "c"), c("t/1", "t"), c("t/2", "t")];
    const order = multiqueueOrder(input({ candidates }), 6).map((p) => p.candidate.ref);
    expect(order.slice(0, 4).sort()).toEqual(["a/0", "b/1", "c/1", "t/1"]);
    // b and c have no more candidates: their shares go to the spill queue t first, so t gets the next pick before a.
    expect(order.slice(4)).toEqual(["t/2", "a/1"]);
  });

  it("picks the queue furthest below its target, from the live claims", () => {
    const candidates = [c("a/1", "a"), c("b/1", "b"), c("t/1", "t")];
    expect(multiqueuePick(input({ candidates, claims: { a: 2, t: 1, c: 1 } }))?.candidate.ref).toBe("b/1");
    expect(multiqueuePick(input({ candidates, claims: { a: 0, b: 3, t: 3, c: 1 } }))).toMatchObject({ candidate: { ref: "a/1" }, load: 0 });
  });

  it("keeps a memory of the service: with one worker at a time, the served picks take the picks round the queues", () => {
    const queues = [{ id: "a", share: 1 }, { id: "t", share: 1 }];
    const candidates = [c("a/1", "a"), c("t/1", "t")];
    // With no claim and no served pick, a tie goes to the first queue.
    expect(multiqueuePick(input({ queues, candidates }))?.candidate.ref).toBe("a/1");
    // a served one pick in the window, so the next pick goes to t, also with no live claim.
    expect(multiqueuePick(input({ queues, candidates, served: { a: 1 } }))).toMatchObject({ candidate: { ref: "t/1" }, load: 0 });
    expect(multiqueuePick(input({ queues, candidates, claims: { t: 1 }, served: { a: 1 } }))?.candidate.ref).toBe("a/1");
  });

  it("follows the weights of the shares", () => {
    const queues = [{ id: "a", share: 3 }, { id: "t", share: 1 }];
    const candidates = [...Array.from({ length: 10 }, (_, i) => c(`a/${i}`, "a")), ...Array.from({ length: 10 }, (_, i) => c(`t/${i}`, "t"))];
    const order = multiqueueOrder(input({ queues, candidates }), 8).map((p) => p.candidate.queue);
    expect(order.filter((q) => q === "a")).toHaveLength(6);
    expect(order.filter((q) => q === "t")).toHaveLength(2);
  });

  it("gives a complete queue's whole share to the spill queue", () => {
    const candidates = [...Array.from({ length: 6 }, (_, i) => c(`a/${i}`, "a")), ...Array.from({ length: 6 }, (_, i) => c(`t/${i}`, "t"))];
    const order = multiqueueOrder(input({ queues: [{ id: "a", share: 1 }, { id: "done", share: 1 }, { id: "t", share: 1 }], candidates }), 6);
    expect(order.filter((p) => p.candidate.queue === "t")).toHaveLength(4);
  });

  it("orders a queue by priority, then a warm repository, then the oldest, then the input order", () => {
    const candidates = [
      c("a/old-p2", "a", { since: NOW - 9 * HOUR }),
      c("a/warm-p2", "a", { repo: "o/warm" }),
      c("a/p1", "a", { priority: 1 }),
      c("a/new-p2", "a"),
      c("a/new-p2-second", "a"),
    ];
    const order = multiqueueOrder(input({ queues: [{ id: "a", share: 1 }], spill: null, candidates, warm: ["o/warm"] })).map((p) => p.candidate.ref);
    expect(order).toEqual(["a/p1", "a/warm-p2", "a/old-p2", "a/new-p2", "a/new-p2-second"]);
  });

  it("ages a queue whose oldest candidate waits: aging breaks a tie, and a full aging adds one worker", () => {
    const candidates = [c("a/1", "a"), c("t/1", "t", { since: NOW - 12 * HOUR })];
    const queues = [{ id: "a", share: 1 }, { id: "t", share: 1 }];
    expect(multiqueuePick(input({ queues, candidates, agingMs: 24 * HOUR }))).toMatchObject({ candidate: { ref: "t/1" }, aging: 0.5 });
    // t has one claim more than a. A wait of a full aging period gives t the pick, and a half period does not.
    expect(multiqueuePick(input({ queues, candidates, claims: { t: 1 }, agingMs: 24 * HOUR }))?.candidate.ref).toBe("a/1");
    const old = [c("a/1", "a", { since: NOW }), c("t/1", "t", { since: NOW - 48 * HOUR })];
    expect(multiqueuePick(input({ queues, candidates: old, claims: { t: 1 }, agingMs: 24 * HOUR }))?.candidate.ref).toBe("t/1");
  });

  it("gives the next pick to an overdue candidate of a high priority, also over the shares", () => {
    const queues = [{ id: "a", share: 1 }, { id: "t", share: 1 }];
    const overdue = { afterMs: 24 * HOUR, maxPriority: 1 };
    const candidates = [
      c("a/new-p1", "a", { priority: 1, since: NOW }),
      c("a/late-p1", "a", { priority: 1, since: NOW - 30 * HOUR }),
      c("a/late-p3", "a", { priority: 3, since: NOW - 90 * HOUR }),
      c("t/1", "t", { priority: 0, since: NOW }),
    ];
    // a has 3 claims and t none, so the shares give t the pick. The overdue P1 item of a goes first.
    expect(multiqueuePick(input({ queues, candidates, claims: { a: 3 }, overdue }))?.candidate.ref).toBe("a/late-p1");
    // The P3 item is past the wait, but under the priority limit: it does not jump the queue.
    const order = multiqueueOrder(input({ queues, candidates, claims: { a: 3 }, overdue })).map((p) => p.candidate.ref);
    expect(order.slice(0, 2)).toEqual(["a/late-p1", "t/1"]);
    expect(order.indexOf("a/late-p3")).toBe(3);
    // With no rule, the shares decide.
    expect(multiqueuePick(input({ queues, candidates, claims: { a: 3 } }))?.candidate.ref).toBe("t/1");
  });

  it("gives no pick with no candidate, and leaves out a candidate of an unknown queue", () => {
    expect(multiqueuePick(input({}))).toBeNull();
    expect(multiqueueOrder(input({ candidates: [c("x/1", "x"), c("a/1", "a")] })).map((p) => p.candidate.ref)).toEqual(["a/1"]);
  });

  it("picks each candidate one time, and while each queue has a candidate, no queue is more than one pick ahead", () => {
    // Each mix of 0, 1, 3 or 7 candidates in each of the four queues: 256 cases, with fixed priorities and ages.
    const sizes = [0, 1, 3, 7];
    for (let mix = 0; mix < 256; mix++) {
      const counts = FOUR.map((_, k) => sizes[Math.floor(mix / 4 ** k) % 4] ?? 0);
      const candidates = FOUR.flatMap((q, k) => Array.from({ length: counts[k] ?? 0 }, (_, i) => c(`${q.id}/${i}`, q.id, { priority: (i + k) % 4, since: NOW - ((i * 7 + k) % 72) * HOUR })));
      const order = multiqueueOrder(input({ candidates }));
      const refs = order.map((p) => p.candidate.ref);
      expect(new Set(refs).size).toBe(refs.length);
      expect(refs.length).toBe(candidates.length);
      const left = (k: number, upTo: number) => (counts[k] ?? 0) - order.slice(0, upTo).filter((p) => p.candidate.queue === FOUR[k]?.id).length;
      for (let n = 1; n <= order.length; n++) {
        if (FOUR.some((_, k) => left(k, n) === 0)) break;
        const taken = FOUR.map((q) => order.slice(0, n).filter((p) => p.candidate.queue === q.id).length);
        expect(Math.max(...taken) - Math.min(...taken)).toBeLessThanOrEqual(1);
      }
    }
  });
}

describe("the multiqueue: each queue gets its share of the workers", () => {
  pickCases(flatOrder, flatPick);

  it("keeps no worker idle: a queue with no candidate gives its unused part to the spill queue, else to the others by share", () => {
    const work = (ids: string[]) => (id: string) => ids.includes(id);
    // 8 workers: each target is 2. b has no candidate and 1 claim, so 1 goes to t.
    expect(Object.fromEntries(targets(FOUR, "t", { b: 1 }, work(["a", "c", "t"]), 8))).toEqual({ a: 2, c: 2, t: 3 });
    // The spill queue has no candidate: the part goes to a and c by their shares.
    expect(Object.fromEntries(targets(FOUR, "t", { b: 1 }, work(["a", "c"]), 8))).toEqual({ a: 3.5, c: 3.5 });
    expect(Object.fromEntries(targets(FOUR, null, {}, work(["a"]), 4))).toEqual({ a: 4 });
    // A queue with claims over its target gives nothing.
    expect(Object.fromEntries(targets(FOUR, "t", { b: 5 }, work(["a", "c", "t"]), 8))).toEqual({ a: 2, c: 2, t: 2 });
  });

  it("finds the problems of the queues", () => {
    expect(multiqueueProblems(FOUR, "t")).toEqual([]);
    expect(multiqueueProblems([{ id: "a", share: 0 }, { id: "a", share: 1 }, { id: "", share: 1 }], "z")).toEqual([
      "The queue a needs a share above 0.",
      "The queue a is in the list two times.",
      "A queue needs an id.",
      "The spill queue z is not in the list of queues.",
    ]);
  });

  it("has a record of the first implementation for each input of the cases above, and no other input", () => {
    expect([...recorded].sort()).toEqual(Object.keys(GOLDEN.ported).sort());
  });
});

describe("the multiqueue as the policy of the engine: one tick gives the picks of the flat entry", () => {
  pickCases(engineOrder, enginePick);
});
