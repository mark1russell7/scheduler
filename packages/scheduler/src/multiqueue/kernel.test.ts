import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { recordForm } from "../../test/golden-record.ts";
import { tickOrder } from "../../test/support.ts";
import { multiqueueOrder, type MultiqueueInput } from "./index.ts";
import { shareOrder, shareProblems, shareTargets, type OverdueRule, type QueueShare, type ShareEntry, type ShareInput } from "./kernel.ts";

// A fixed time, so that no test reads the clock.
const NOW = Date.parse("2099-01-05T12:00:00Z");
const HOUR = 3_600_000;
const KEYS = ["key/one", "key/two", "key/three"];

interface Entry extends ShareEntry {
  readonly ref: string;
}

const entry = (ref: string, queue: string, extra: Partial<Entry> = {}): Entry => ({ ref, queue, priority: 2, affinity: null, since: NOW - HOUR, ...extra });
const level = (extra: Partial<ShareInput<Entry>>): ShareInput<Entry> => ({ queues: [], spill: null, entries: [], running: {}, warm: [], now: NOW, agingMs: 0, ...extra });

/** This function gives the picks as plain values: the ref, the queue, the target, the load and the aging of each pick. */
const plain = (input: ShareInput<Entry>, limit?: number): (string | number)[][] =>
  shareOrder(input, limit).map((pick) => [pick.entry.ref, pick.entry.queue, pick.target, pick.load, pick.aging]);

/** The arbitrary of an input of the flat policy with whole counts. The engine can hold each such input as a state. */
const wholeInputArb: fc.Arbitrary<MultiqueueInput> = fc
  .record({
    shares: fc.array(fc.constantFrom(1, 1, 2, 3, 0.5, 2.5), { minLength: 1, maxLength: 5 }),
    spill: fc.option(fc.nat({ max: 4 }), { nil: null }),
    candidates: fc.array(
      fc.record({
        queue: fc.nat({ max: 5 }),
        priority: fc.integer({ min: 0, max: 3 }),
        repo: fc.option(fc.nat({ max: 2 }), { nil: null }),
        hours: fc.integer({ min: 0, max: 96 }),
      }),
      { maxLength: 20 },
    ),
    claims: fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 5 }),
    served: fc.option(fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 5 }), { nil: null }),
    warm: fc.subarray(KEYS),
    agingMs: fc.constantFrom(0, 6 * HOUR, 24 * HOUR),
    overdue: fc.option(fc.record({ afterMs: fc.constantFrom(HOUR, 24 * HOUR, 48 * HOUR), maxPriority: fc.integer({ min: 0, max: 3 }) }), { nil: null }),
  })
  .map(({ shares, spill, candidates, claims, served, warm, agingMs, overdue }) => {
    const queues = shares.map((share, i) => ({ id: `q${i}`, share }));
    const counts = (values: readonly number[]): Record<string, number> => Object.fromEntries(values.slice(0, queues.length).map((count, i) => [`q${i}`, count]));
    return {
      queues,
      spill: spill === null ? null : `q${spill % queues.length}`,
      // The queue with the largest number is not in the list of queues.
      candidates: candidates.map((item, i) => ({
        ref: `job/${i}`,
        queue: item.queue === 5 ? "x" : `q${item.queue % queues.length}`,
        priority: item.priority,
        repo: item.repo === null ? null : (KEYS[item.repo] ?? null),
        since: NOW - item.hours * HOUR,
      })),
      claims: counts(claims),
      ...(served === null ? {} : { served: counts(served) }),
      warm,
      now: NOW,
      agingMs,
      ...(overdue === null ? {} : { overdue }),
    };
  });

describe("the share rule of one level", () => {
  it("gives the picks with the facts of each queue at the time of the pick", () => {
    const queues = [{ id: "a", share: 3 }, { id: "b", share: 1 }];
    const entries = [entry("a/0", "a"), entry("a/1", "a"), entry("a/2", "a"), entry("b/0", "b")];
    expect(plain(level({ queues, entries }))).toEqual([
      ["a/0", "a", 0.75, 0, 0],
      ["a/1", "a", 1.5, 1, 0],
      ["b/0", "b", 0.75, 0, 0],
      // The queue b has no entry and one earlier pick, so it has no unused part to give.
      ["a/2", "a", 3, 2, 0],
    ]);
  });

  it("gives the entry objects of the input, and does not change the input", () => {
    const entries = [entry("a/0", "a"), entry("b/0", "b")];
    const input = level({ queues: [{ id: "a", share: 1 }, { id: "b", share: 1 }], entries });
    const before = JSON.stringify(input);
    const picks = shareOrder(input);
    expect(picks.map((pick) => pick.entry)).toEqual(entries);
    picks.forEach((pick) => expect(entries).toContain(pick.entry));
    expect(JSON.stringify(input)).toBe(before);
  });

  it("gives no pick for a limit of 0, for no queue and for queues with no share", () => {
    const entries = [entry("a/0", "a")];
    expect(shareOrder(level({ queues: [{ id: "a", share: 1 }], entries }), 0)).toEqual([]);
    expect(shareOrder(level({ entries }))).toEqual([]);
    expect([...shareTargets([{ id: "a", share: 0 }], null, {}, () => true, 4)]).toEqual([]);
  });

  it("takes a queue id that is a name of Object.prototype as each other id", () => {
    const ids = ["constructor", "__proto__", "toString", "hasOwnProperty"];
    const plainIds = ["q0", "q1", "q2", "q3"];
    const build = (names: readonly string[]): ShareInput<Entry> => {
      const queues = names.map((id, i) => ({ id, share: i === 0 ? 2 : 1 }));
      const entries = names.flatMap((id, k) => Array.from({ length: 3 }, (_, i) => entry(`${k}/${i}`, id, { priority: (i + k) % 3, since: NOW - (i + k) * HOUR })));
      // A record from JSON has each key as its own key, also the key __proto__.
      const running = JSON.parse(`{"${names[1] ?? ""}": 2, "${names[2] ?? ""}": 1}`) as Record<string, number>;
      const served = JSON.parse(`{"${names[0] ?? ""}": 1}`) as Record<string, number>;
      return level({ queues, spill: names[3] ?? null, entries, running, served, agingMs: 6 * HOUR });
    };
    const picks = plain(build(ids));
    expect(picks).toHaveLength(12);
    expect(picks.flat().every((value) => typeof value === "string" || Number.isFinite(value))).toBe(true);
    const renamed = plain(build(plainIds)).map(([ref, queue, ...numbers]) => [ref, ids[plainIds.indexOf(String(queue))], ...numbers]);
    expect(picks).toEqual(renamed);
    // The counts of the record are in the loads: the queue with 2 running entries starts with the load 2.
    expect(picks.find(([, queue]) => queue === "__proto__")?.[3]).toBe(2);
    expect(Object.fromEntries(shareTargets([{ id: "constructor", share: 1 }, { id: "toString", share: 1 }], null, {}, (id) => id === "toString", 4))).toEqual({ toString: 4 });
    expect(shareProblems(ids.map((id) => ({ id, share: 1 })), "__proto__")).toEqual([]);
  });

  it("does not read a count of a queue from Object.prototype", () => {
    const queues = [{ id: "valueOf", share: 1 }, { id: "b", share: 1 }];
    const entries = [entry("v/0", "valueOf"), entry("b/0", "b")];
    // The records have no count for the queue valueOf, so its load is 0 and the first queue gets the tie.
    expect(plain(level({ queues, entries }))).toEqual([
      ["v/0", "valueOf", 0.5, 0, 0],
      ["b/0", "b", 1, 0, 0],
    ]);
  });

  it("gives the same picks when the queues have other ids", async () => {
    await fc.assert(
      fc.property(wholeInputArb, fc.constantFrom(1, 2, 5, Number.POSITIVE_INFINITY), (input, limit) => {
        // The new ids are whole numbers in a falling order. An object lists such keys in a rising order.
        const rename = (id: string): string => (id === "x" ? "x" : String(90 - Number(id.slice(1)) * 7));
        const renamed: MultiqueueInput = {
          ...input,
          queues: input.queues.map((queue) => ({ ...queue, id: rename(queue.id) })),
          spill: input.spill === null ? null : rename(input.spill),
          candidates: input.candidates.map((candidate) => ({ ...candidate, queue: rename(candidate.queue) })),
          claims: Object.fromEntries(Object.entries(input.claims).map(([id, count]) => [rename(id), count])),
          ...(input.served === undefined ? {} : { served: Object.fromEntries(Object.entries(input.served).map(([id, count]) => [rename(id), count])) }),
        };
        expect(recordForm(multiqueueOrder(renamed, limit))).toEqual(recordForm(multiqueueOrder(input, limit)));
      }),
      { numRuns: 150 },
    );
  });

  it("holds each queue near its share: after each count of picks, a queue with work has its share of the picks", async () => {
    const sharesArb = fc.array(fc.constantFrom(1, 2, 3, 0.5, 2.5), { minLength: 1, maxLength: 5 });
    await fc.assert(
      fc.property(sharesArb, fc.integer({ min: 1, max: 60 }), (shares, count) => {
        const queues: QueueShare[] = shares.map((share, i) => ({ id: `q${i}`, share }));
        // Each queue has more entries than the picks, so each queue has work at each pick.
        const entries = queues.flatMap((queue) => Array.from({ length: count }, (_, i) => entry(`${queue.id}/${i}`, queue.id)));
        const picks = shareOrder(level({ queues, entries }), count);
        expect(picks).toHaveLength(count);
        const total = shares.reduce((sum, share) => sum + share, 0);
        const taken = new Map(queues.map((queue) => [queue.id, 0]));
        picks.forEach((pick, i) => {
          taken.set(pick.entry.queue, (taken.get(pick.entry.queue) ?? 0) + 1);
          for (const queue of queues) {
            const fair = ((i + 1) * queue.share) / total;
            const got = taken.get(queue.id) ?? 0;
            // A queue is never one full pick above its share, and the other queues are together never more above theirs.
            expect(got).toBeLessThan(fair + 1 + 1e-6);
            expect(got).toBeGreaterThan(fair - (queues.length - 1) - 1e-6);
          }
        });
      }),
      { numRuns: 100 },
    );
  });

  it("gives the picks of the flat entry from one tick of the engine, for each input with whole counts", async () => {
    await fc.assert(
      fc.property(wholeInputArb, fc.constantFrom(1, 2, 5, Number.POSITIVE_INFINITY), (input, limit) => {
        const flat = multiqueueOrder(input, limit);
        const engine = tickOrder(input, limit);
        expect(recordForm(engine)).toEqual(recordForm(flat));
        engine.forEach((pick, i) => expect(pick.candidate).toBe(flat[i]?.candidate));
      }),
      { numRuns: 150 },
    );
  });
});

/** The arbitrary of one tier of the overdue rule. The wait 0 makes the priorities of the tier urgent. */
const tierArb: fc.Arbitrary<OverdueRule> = fc.record({ afterMs: fc.constantFrom(0, HOUR, 24 * HOUR, 48 * HOUR), maxPriority: fc.integer({ min: 0, max: 3 }) });

/** The arbitrary of one level with each count, share and age, and with no overdue rule. A test adds the tiers. */
const tieredLevelArb: fc.Arbitrary<ShareInput<Entry>> = fc
  .record({
    shares: fc.array(fc.constantFrom(1, 1, 2, 3, 0.5, 2.5), { minLength: 1, maxLength: 4 }),
    spill: fc.option(fc.nat({ max: 3 }), { nil: null }),
    entries: fc.array(
      fc.record({
        queue: fc.nat({ max: 4 }),
        priority: fc.integer({ min: 0, max: 3 }),
        key: fc.option(fc.nat({ max: 2 }), { nil: null }),
        minutes: fc.integer({ min: 0, max: 96 * 60 }),
      }),
      { maxLength: 30 },
    ),
    running: fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 4 }),
    served: fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 4 }),
    warm: fc.subarray(KEYS),
    agingMs: fc.constantFrom(0, 6 * HOUR, 24 * HOUR),
  })
  .map(({ shares, spill, entries, running, served, warm, agingMs }) => {
    const queues = shares.map((share, i) => ({ id: `q${i}`, share }));
    const counts = (values: readonly number[]): Record<string, number> => Object.fromEntries(values.slice(0, queues.length).map((count, i) => [`q${i}`, count]));
    return level({
      queues,
      spill: spill === null ? null : `q${spill % queues.length}`,
      // The queue with the largest number is not in the list of queues.
      entries: entries.map((item, i) =>
        entry(`e/${i}`, item.queue === 4 ? "x" : `q${item.queue % queues.length}`, {
          priority: item.priority,
          affinity: item.key === null ? null : (KEYS[item.key] ?? null),
          since: NOW - item.minutes * 60_000,
        }),
      ),
      running: counts(running),
      served: counts(served),
      warm,
      agingMs,
    });
  });

/** The arbitrary of a limit of the picks. */
const limitArb = fc.constantFrom(1, 2, 5, Number.POSITIVE_INFINITY);

describe("the overdue tiers of one level", () => {
  it("does not let an overdue entry go before an entry of a better priority of its queue", () => {
    const queues = [{ id: "a", share: 1 }];
    // The rule of the observed defect: the priorities 0 and 1 are overdue after 24 hours.
    const overdue = { afterMs: 24 * HOUR, maxPriority: 1 };
    const entries = [entry("a/late-p1", "a", { priority: 1, since: NOW - 25 * HOUR }), entry("a/new-p0", "a", { priority: 0, since: NOW })];
    expect(plain(level({ queues, entries, overdue })).map(([ref]) => ref)).toEqual(["a/new-p0", "a/late-p1"]);
    // In one priority, the overdue entry goes first, also before a warm affinity key.
    const same = [entry("a/warm-p1", "a", { priority: 1, affinity: "key/one", since: NOW }), ...entries];
    expect(plain(level({ queues, entries: same, warm: ["key/one"], overdue })).map(([ref]) => ref)).toEqual(["a/new-p0", "a/late-p1", "a/warm-p1"]);
  });

  it("gives the pick to an urgent priority of another queue before an overdue first entry of a worse priority", () => {
    const queues = [{ id: "a", share: 1 }, { id: "b", share: 1 }];
    const entries = [entry("a/late-p1", "a", { priority: 1, since: NOW - 25 * HOUR }), entry("b/new-p0", "b", { priority: 0, since: NOW })];
    // The queue a has no load and the queue b has 3 running entries, so the shares give the pick to a.
    const input = { queues, entries, running: { b: 3 } };
    const day = { afterMs: 24 * HOUR, maxPriority: 1 };
    expect(plain(level({ ...input, overdue: day })).map(([ref]) => ref)).toEqual(["a/late-p1", "b/new-p0"]);
    // A tier with the wait 0 makes the priority 0 urgent. Its first entry gets the pick, also over the shares.
    expect(plain(level({ ...input, overdue: [day, { afterMs: 0, maxPriority: 0 }] })).map(([ref]) => ref)).toEqual(["b/new-p0", "a/late-p1"]);
    // Of two overdue first entries of one priority, the oldest goes first, also over the shares.
    const two = [entry("a/late-p1", "a", { priority: 1, since: NOW - 25 * HOUR }), entry("b/later-p1", "b", { priority: 1, since: NOW - 30 * HOUR })];
    expect(plain(level({ queues, entries: two, overdue: day })).map(([ref]) => ref)).toEqual(["b/later-p1", "a/late-p1"]);
  });

  it("keeps the order of the priorities in the picks of each queue", async () => {
    await fc.assert(
      fc.property(tieredLevelArb, fc.array(tierArb, { maxLength: 3 }), limitArb, (input, tiers, limit) => {
        const last = new Map<string, number>();
        for (const pick of shareOrder({ ...input, overdue: tiers }, limit)) {
          const { queue, priority } = pick.entry;
          expect(priority).toBeGreaterThanOrEqual(last.get(queue) ?? 0);
          last.set(queue, priority);
        }
      }),
      { numRuns: 300, seed: seedOf("multiqueue overdue priority order") },
    );
  });

  it("with an urgent tier for the priority 0, picks each entry of the priority 0 before each other entry", async () => {
    await fc.assert(
      fc.property(tieredLevelArb, fc.array(tierArb, { maxLength: 3 }), fc.nat({ max: 3 }), limitArb, (input, others, at, limit) => {
        const tiers = [...others.slice(0, at), { afterMs: 0, maxPriority: 0 }, ...others.slice(at)];
        const picks = shareOrder({ ...input, overdue: tiers }, limit);
        const urgent = picks.filter((pick) => pick.entry.priority === 0);
        // The picks of the priority 0 are the first picks.
        expect(picks.slice(0, urgent.length)).toEqual(urgent);
        // While an entry of the priority 0 waits in a known queue, no pick takes an entry of an other priority.
        const known = new Set(input.queues.map((queue) => queue.id));
        const waiting = input.entries.filter((item) => item.priority === 0 && known.has(item.queue)).length;
        expect(urgent.length).toBe(Math.min(waiting, picks.length));
      }),
      { numRuns: 300, seed: seedOf("multiqueue overdue urgent tier") },
    );
  });

  it("gives the same picks for one rule and for the list of that one rule, and for no rule and an empty list", async () => {
    await fc.assert(
      fc.property(tieredLevelArb, tierArb, limitArb, (input, tier, limit) => {
        expect(shareOrder({ ...input, overdue: tier }, limit)).toEqual(shareOrder({ ...input, overdue: [tier] }, limit));
        expect(shareOrder({ ...input, overdue: [] }, limit)).toEqual(shareOrder(input, limit));
      }),
      { numRuns: 200, seed: seedOf("multiqueue overdue one tier") },
    );
  });

  it("gives the picks of the flat entry from one tick of the engine, for an urgent tier and an overdue tier", async () => {
    await fc.assert(
      fc.property(wholeInputArb, fc.integer({ min: 0, max: 3 }), fc.constantFrom(1, 2, 5, Number.POSITIVE_INFINITY), (input, urgent, limit) => {
        // The engine holds the urgent tier in the params `urgent` and `urgentMaxPriority`.
        const tiers: OverdueRule[] = [{ afterMs: 0, maxPriority: urgent }];
        if (input.overdue !== undefined) tiers.push(...("afterMs" in input.overdue ? [input.overdue] : input.overdue));
        const tiered = { ...input, overdue: tiers };
        expect(recordForm(tickOrder(tiered, limit))).toEqual(recordForm(multiqueueOrder(tiered, limit)));
      }),
      { numRuns: 150, seed: seedOf("multiqueue engine urgent tier") },
    );
  });
});

/** The arbitrary of the flags `first` of the queues of one level. A level has at most 4 queues. */
const flagsArb = fc.array(fc.boolean(), { minLength: 4, maxLength: 4 });

/** This function gives an input whose queues have the flags `first`. */
const withFlags = (input: ShareInput<Entry>, flags: readonly boolean[]): ShareInput<Entry> => ({
  ...input,
  queues: input.queues.map((queue, i) => ({ ...queue, first: flags[i] === true })),
});

describe("the first queues of one level", () => {
  it("gives no pick to another queue while a first queue has an entry", async () => {
    await fc.assert(
      fc.property(tieredLevelArb, flagsArb, fc.array(tierArb, { maxLength: 3 }), limitArb, (input, flags, tiers, limit) => {
        const flagged = withFlags({ ...input, overdue: tiers }, flags);
        const firstQueues = new Set(flagged.queues.filter((queue) => queue.first === true).map((queue) => queue.id));
        const waiting = flagged.entries.filter((item) => firstQueues.has(item.queue)).length;
        const picks = shareOrder(flagged, limit);
        // The picks of the first queues are the first picks, and they take each entry of these queues.
        const lead = picks.slice(0, Math.min(waiting, picks.length));
        expect(lead.filter((pick) => !firstQueues.has(pick.entry.queue))).toEqual([]);
        // The flag drops no entry: the picks are as many as with no flag.
        expect(picks.length).toBe(shareOrder({ ...input, overdue: tiers }, limit).length);
      }),
      { numRuns: 300, seed: seedOf("multiqueue first queues") },
    );
  });

  it("gives the same picks for no flag, for the flag false, and for the flag on each queue", async () => {
    await fc.assert(
      fc.property(tieredLevelArb, fc.array(tierArb, { maxLength: 3 }), limitArb, (input, tiers, limit) => {
        const tiered = { ...input, overdue: tiers };
        const picks = shareOrder(tiered, limit);
        expect(shareOrder(withFlags(tiered, []), limit)).toEqual(picks);
        expect(shareOrder(withFlags(tiered, [true, true, true, true]), limit)).toEqual(picks);
      }),
      { numRuns: 200, seed: seedOf("multiqueue first queues off") },
    );
  });
});

describe("the rank of the entries of one level", () => {
  const queues = [{ id: "a", share: 1 }];
  const refs = (extra: Partial<ShareInput<Entry>>): (string | number | undefined)[] => plain(level({ queues, ranked: true, ...extra })).map(([ref]) => ref);

  it("gives the order of the input in a queue, before the priority, the warm key and the age", () => {
    const entries = [entry("a/p2", "a"), entry("a/p0", "a", { priority: 0 }), entry("a/warm-p1", "a", { priority: 1, affinity: "key/one", since: NOW - 9 * HOUR })];
    expect(refs({ entries, warm: ["key/one"] })).toEqual(["a/p2", "a/p0", "a/warm-p1"]);
    // With no rank, the priority decides.
    expect(refs({ entries, warm: ["key/one"], ranked: false })).toEqual(["a/p0", "a/warm-p1", "a/p2"]);
  });

  it("keeps the overdue entries, and each entry of a better priority, before the other entries", () => {
    const entries = [
      entry("a/p2", "a"),
      entry("a/late-p1", "a", { priority: 1, since: NOW - 25 * HOUR }),
      entry("a/new-p1", "a", { priority: 1 }),
      entry("a/new-p0", "a", { priority: 0 }),
      entry("a/later-p1", "a", { priority: 1, since: NOW - 30 * HOUR }),
    ];
    // The rank and not the age orders the two overdue entries.
    expect(refs({ entries, overdue: { afterMs: 24 * HOUR, maxPriority: 1 } })).toEqual(["a/new-p0", "a/late-p1", "a/later-p1", "a/p2", "a/new-p1"]);
  });

  it("compares the rank and not the age of the overdue first entries of two queues", () => {
    const two = [{ id: "a", share: 1 }, { id: "b", share: 1 }];
    const entries = [entry("b/late", "b", { since: NOW - 25 * HOUR }), entry("a/later", "a", { since: NOW - 30 * HOUR })];
    const input = { queues: two, entries, running: { b: 3 }, overdue: { afterMs: 24 * HOUR, maxPriority: 2 } };
    expect(refs(input)).toEqual(["b/late", "a/later"]);
    expect(refs({ ...input, ranked: false })).toEqual(["a/later", "b/late"]);
  });

  it("with no overdue rule, picks the entries of each queue in the order of the input", async () => {
    await fc.assert(
      fc.property(tieredLevelArb, flagsArb, limitArb, (input, flags, limit) => {
        const last = new Map<string, number>();
        for (const pick of shareOrder({ ...withFlags(input, flags), ranked: true }, limit)) {
          const place = input.entries.indexOf(pick.entry);
          expect(place).toBeGreaterThan(last.get(pick.entry.queue) ?? -1);
          last.set(pick.entry.queue, place);
        }
      }),
      { numRuns: 300, seed: seedOf("multiqueue rank order") },
    );
  });

  it("with an urgent tier for the priority 0, picks each entry of the priority 0 before each other entry", async () => {
    await fc.assert(
      fc.property(tieredLevelArb, limitArb, (input, limit) => {
        const picks = shareOrder({ ...input, ranked: true, overdue: { afterMs: 0, maxPriority: 0 } }, limit);
        const known = new Set(input.queues.map((queue) => queue.id));
        const urgent = input.entries.filter((item) => item.priority === 0 && known.has(item.queue));
        // The rank decides the order of the urgent entries, also over the shares.
        expect(picks.slice(0, urgent.length).map((pick) => pick.entry)).toEqual(urgent.slice(0, picks.length));
      }),
      { numRuns: 300, seed: seedOf("multiqueue rank urgent") },
    );
  });

  it("gives the picks of the order with no rank for a list that has this order", async () => {
    await fc.assert(
      fc.property(tieredLevelArb, fc.array(tierArb, { maxLength: 3 }), (input, tiers) => {
        // No entry has an affinity key, so the priority and the age give the order of each queue.
        const entries = input.entries.map((item) => ({ ...item, affinity: null })).sort((a, b) => a.priority - b.priority || a.since - b.since);
        const sorted = { ...input, entries, overdue: tiers };
        const order = (picks: readonly { readonly entry: Entry }[], queue: string): string[] => picks.filter((pick) => pick.entry.queue === queue).map((pick) => pick.entry.ref);
        for (const { id } of input.queues) expect(order(shareOrder({ ...sorted, ranked: true }), id)).toEqual(order(shareOrder(sorted), id));
      }),
      { numRuns: 200, seed: seedOf("multiqueue rank sorted") },
    );
  });

  it("gives the rank of the candidates from the flat entry", () => {
    const candidate = (ref: string, priority: number) => ({ ref, queue: "a", priority, repo: null, since: 0 });
    const input: MultiqueueInput = { queues, spill: null, candidates: [candidate("a/worth", 3), candidate("a/p0", 0)], claims: {}, warm: [], now: 0, agingMs: 0 };
    expect(multiqueueOrder({ ...input, ranked: true }).map((pick) => pick.candidate.ref)).toEqual(["a/worth", "a/p0"]);
    expect(multiqueueOrder(input).map((pick) => pick.candidate.ref)).toEqual(["a/p0", "a/worth"]);
  });
});

describe("one pick of a long queue", () => {
  const entryArb = fc.record({ queue: fc.nat(3), priority: fc.nat(2), affinity: fc.option(fc.constantFrom(...KEYS), { nil: null }), hours: fc.integer({ min: 0, max: 60 }), overlap: fc.nat(2) });

  it("is the first pick of the full order", async () => {
    await fc.assert(
      fc.property(fc.array(entryArb, { maxLength: 30 }), fc.boolean(), fc.boolean(), fc.subarray(KEYS), (items, ranked, first, warm) => {
        const input = level({
          queues: [0, 1, 2].map((k) => ({ id: `q${k}`, share: 1 + k, ...(first && k === 2 ? { first: true } : {}) })),
          spill: "q0",
          entries: items.map((item, k) => entry(`e${k}`, `q${item.queue}`, { priority: item.priority, affinity: item.affinity, since: NOW - item.hours * HOUR, overlap: item.overlap })),
          running: { q1: 2 },
          warm,
          agingMs: 24 * HOUR,
          overdue: { afterMs: 30 * HOUR, maxPriority: 1 },
          ranked,
        });
        expect(shareOrder(input, 1)).toEqual(shareOrder(input).slice(0, 1));
      }),
    );
  });

  it("does not sort the entries", () => {
    // Each comparison of a sort reads the priority of two entries. One look at each entry reads its priority a few times.
    let reads = 0;
    const entries = Array.from({ length: 1000 }, (_, k): Entry => {
      const priority = (k * 7919) % 1000;
      return { ...entry(`e${k}`, "q0"), get priority() { return (reads += 1) > 0 ? priority : 0; } };
    });
    const pick = shareOrder(level({ queues: [{ id: "q0", share: 1 }], entries }), 1)[0];
    expect(pick?.entry.ref).toBe("e0");
    expect(reads).toBeLessThan(5 * entries.length);
  });
});
