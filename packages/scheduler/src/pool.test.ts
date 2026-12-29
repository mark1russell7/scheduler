import { random, seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { accountsFromReadings, DAY_MS, paceOf, POOL_WEEK_MS, poolAccount, poolOf, poolSummary, poolText, resetKey, type PoolAccountInput } from "./pool.ts";

// A fixed time, so that no test reads the clock.
const NOW = Date.parse("2099-01-05T12:00:00Z");
const HOUR = 3_600_000;
const B = 1_000; // the tokens of one window of one account

describe("the state of one account", () => {
  it("reads a reading with no use after it, and a reading of the account in use that is fresh", () => {
    const account = poolAccount({ account: "a", reading: { at: NOW - HOUR, percent: 40, resetsAt: NOW + DAY_MS }, lastUsed: NOW - 2 * HOUR }, NOW);
    expect(account).toEqual({ account: "a", state: "read", left: 0.6, resetsAt: NOW + DAY_MS, readAt: NOW - HOUR });
    // The account in use: its use is now, and its reading is a minute old. The slack keeps it.
    expect(poolAccount({ account: "a", reading: { at: NOW - 60_000, percent: 90, resetsAt: NOW + DAY_MS }, lastUsed: NOW }, NOW).state).toBe("read");
  });

  it("gives unknown, never 0 or 100, for a use after the reading, no reading and a bad reading", () => {
    const used = poolAccount({ account: "a", reading: { at: NOW - DAY_MS, percent: 40, resetsAt: NOW + DAY_MS }, lastUsed: NOW - HOUR }, NOW);
    expect(used).toEqual({ account: "a", state: "unknown", left: null, resetsAt: null, readAt: NOW - DAY_MS });
    expect(poolAccount({ account: "a" }, NOW).state).toBe("unknown");
    expect(poolAccount({ account: "a", reading: { at: NOW, percent: 140, resetsAt: NOW + DAY_MS } }, NOW).state).toBe("unknown");
    expect(poolAccount({ account: "a", reading: { at: NOW + DAY_MS, percent: 10, resetsAt: NOW + 2 * DAY_MS } }, NOW).state).toBe("unknown");
  });

  it("gives a full window after a reset with no use after it, and the next reset one week later", () => {
    const reset = NOW - 2 * DAY_MS;
    const account = poolAccount({ account: "a", reading: { at: NOW - 3 * DAY_MS, percent: 100, resetsAt: reset }, lastUsed: NOW - 3 * DAY_MS }, NOW);
    expect(account).toEqual({ account: "a", state: "reset", left: 1, resetsAt: reset + POOL_WEEK_MS, readAt: NOW - 3 * DAY_MS });
    // A use after the reset, with no new reading: unknown.
    expect(poolAccount({ account: "a", reading: { at: NOW - 3 * DAY_MS, percent: 100, resetsAt: reset }, lastUsed: NOW - DAY_MS }, NOW).state).toBe("unknown");
  });
});

// Three accounts, resets at different times, and one account with an old reading.
const IN_USE: PoolAccountInput = { account: "a", reading: { at: NOW - 60_000, percent: 90, resetsAt: NOW + 2 * DAY_MS }, lastUsed: NOW };
const THREE: readonly PoolAccountInput[] = [
  // The account in use: 90% used, a fresh reading, the reset in 2 days.
  IN_USE,
  // Not used since its reading: 20% used, the reset in 5 days.
  { account: "b", reading: { at: NOW - 2 * DAY_MS, percent: 20, resetsAt: NOW + 5 * DAY_MS }, lastUsed: NOW - 2 * DAY_MS },
  // Used after its reading: unknown.
  { account: "c", reading: { at: NOW - 4 * DAY_MS, percent: 50, resetsAt: NOW + 3 * DAY_MS }, lastUsed: NOW - DAY_MS },
];

describe("the pool of all accounts", () => {
  it("adds the capacity left in each known account, and leaves out the unknown account", () => {
    const pool = poolOf(THREE, { now: NOW, budget: B, pace: null });
    expect(pool.accounts.map((account) => account.state)).toEqual(["read", "read", "unknown"]);
    expect(pool.known).toBe(2);
    expect(pool.unknown).toBe(1);
    expect(pool.left).toBeCloseTo(0.1 * B + 0.8 * B, 9);
    expect(pool.capacity).toBe(3 * B);
    expect(pool.forecast).toBe("no-pace");
  });

  it("forecasts from the pool, not from the account in use: 90% on one account is 30% of the pool", () => {
    // Two other accounts are full: the account in use at 90% is 30% of the pool of three.
    const accounts: PoolAccountInput[] = [
      IN_USE,
      { account: "b", reading: { at: NOW - 9 * DAY_MS, percent: 100, resetsAt: NOW - 2 * DAY_MS }, lastUsed: NOW - 9 * DAY_MS },
      { account: "c", reading: { at: NOW - HOUR, percent: 0, resetsAt: NOW + 6 * DAY_MS }, lastUsed: NOW - 3 * HOUR },
    ];
    // The pace of one window a week: a third of the pool.
    const pool = poolOf(accounts, { now: NOW, budget: B, pace: B / 7 });
    expect(1 - pool.left / pool.capacity).toBeCloseTo(0.3, 9);
    expect(pool.paceShare).toBeCloseTo(1 / 3, 9);
    expect(pool.forecast).toBe("lasts");
    expect(pool.emptyAt).toBeNull();
  });

  it("gives the time at which the pool is empty, with the resets inside the horizon", () => {
    // 0.9 B is left now. At 0.5 B a day, "a" (0.1 B, reset in 2 days) empties after 0.2 days, then "b" (0.8 B) after 1.6 more days.
    const pool = poolOf(THREE, { now: NOW, budget: B, pace: 0.5 * B });
    expect(pool.forecast).toBe("empty");
    expect(pool.emptyAt).toBeCloseTo(NOW + 1.8 * DAY_MS, -2);
    // At 0.4 B a day, "a" empties after 0.25 days, and "b" lasts until the reset of "a" at 2 days. The reset gives a full window.
    const slower = poolOf(THREE, { now: NOW, budget: B, pace: 0.4 * B });
    // b has 0.8 - 1.75 x 0.4 = 0.1 left at day 2. Then the order takes "a" (reset at day 9) after "b" (reset at day 5): b empties at
    // day 2.25, and "a" (1 B) lasts until day 4.75. "b" is empty until its reset at day 5, so the pool is empty at day 4.75.
    expect(slower.forecast).toBe("empty");
    expect(slower.emptyAt).toBeCloseTo(NOW + 4.75 * DAY_MS, -2);
  });

  it("gives an earlier or equal empty time for a faster pace, and no forecast with no known account", () => {
    let last = Infinity;
    for (const pace of [0.1, 0.2, 0.3, 0.45, 0.6, 1, 2, 5].map((x) => x * B)) {
      const pool = poolOf(THREE, { now: NOW, budget: B, pace });
      const at = pool.emptyAt ?? Infinity;
      expect(at).toBeLessThanOrEqual(last);
      last = at;
    }
    expect(poolOf([{ account: "a" }], { now: NOW, budget: B, pace: B }).forecast).toBe("no-reading");
    expect(poolOf(THREE, { now: NOW, budget: B, pace: 0 }).forecast).toBe("no-pace");
  });
});

describe("the accounts from a log of readings with no account", () => {
  const W = POOL_WEEK_MS;
  // Three accounts with resets at different times of the week.
  const ra = NOW + 6 * DAY_MS; // the account in use
  const rb = NOW + 4 * HOUR;
  const rc = NOW - 12 * HOUR; // its reset passed
  const rows = [
    { at: NOW - 3 * DAY_MS, percent: 90, resetsAt: rc },
    { at: NOW - 2 * DAY_MS, percent: 100, resetsAt: rc },
    { at: NOW - 20 * HOUR, percent: 80, resetsAt: rb },
    { at: NOW - 9 * HOUR, percent: 96, resetsAt: rb },
    { at: NOW - 8 * HOUR, percent: 1, resetsAt: ra },
    { at: NOW - 60_000, percent: 29, resetsAt: ra },
  ];

  it("gives one account for each reset key, with the last row of the key", () => {
    const accounts = accountsFromReadings(rows, { now: NOW, lastUse: NOW });
    expect(accounts.map((account) => account.account).sort()).toEqual([`reset-${resetKey(ra)}`, `reset-${resetKey(rb)}`, `reset-${resetKey(rc)}`].sort());
    const pool = poolOf(accounts, { now: NOW, budget: B, pace: null });
    const byKey = new Map(pool.accounts.map((account) => [account.account, account]));
    expect(byKey.get(`reset-${resetKey(ra)}`)).toMatchObject({ state: "read" });
    expect(byKey.get(`reset-${resetKey(ra)}`)?.left).toBeCloseTo(0.71, 9);
    expect(byKey.get(`reset-${resetKey(rb)}`)?.state).toBe("read");
    expect(byKey.get(`reset-${resetKey(rb)}`)?.left).toBeCloseTo(0.04, 9);
    expect(byKey.get(`reset-${resetKey(rc)}`)).toMatchObject({ state: "reset", left: 1, resetsAt: rc + W });
    expect(pool.left).toBeCloseTo(1.75 * B, 9);
  });

  it("gives the next resets of one account the same key", () => {
    expect(resetKey(ra + W)).toBe(resetKey(ra));
    expect(resetKey(ra - 3 * W)).toBe(resetKey(ra));
    expect(resetKey(ra + HOUR)).not.toBe(resetKey(ra));
  });

  it("gives unknown for the account in use with an old reading and a new use", () => {
    const old = accountsFromReadings(rows.slice(0, 5), { now: NOW, lastUse: NOW });
    expect(poolOf(old, { now: NOW, budget: B, pace: null }).accounts.find((account) => account.account === `reset-${resetKey(ra)}`)?.state).toBe("unknown");
  });

  it("keeps the highest percent of the window when an idle program writes a lower percent later", () => {
    // An idle program writes 5% after the 29% of the live program. The window is still at 29%, read at the time of the last row.
    const stale = accountsFromReadings([...rows, { at: NOW - 30_000, percent: 5, resetsAt: ra }], { now: NOW, lastUse: NOW });
    expect(stale.find((account) => account.account === `reset-${resetKey(ra)}`)?.reading).toEqual({ at: NOW - 30_000, percent: 29, resetsAt: ra });
    // A row of the last window, after the reset, does not bring back the old window.
    const old = accountsFromReadings([...rows, { at: NOW - 20_000, percent: 100, resetsAt: rc - POOL_WEEK_MS }], { now: NOW, lastUse: NOW });
    expect(old.find((account) => account.account === `reset-${resetKey(rc)}`)?.reading).toEqual({ at: NOW - 20_000, percent: 100, resetsAt: rc });
  });

  it("leaves out a key with no row in two weeks, and a row from the future", () => {
    const accounts = accountsFromReadings([{ at: NOW - 15 * DAY_MS, percent: 10, resetsAt: NOW + DAY_MS }, { at: NOW + DAY_MS, percent: 10, resetsAt: NOW + 2 * DAY_MS }], { now: NOW });
    expect(accounts).toEqual([]);
  });
});

describe("the pace of a group", () => {
  it("divides the tokens of the days by the past time, with the part of the current day", () => {
    expect(paceOf([3, 3, 3, 3, 3, 3, 1.5], 0.5)).toBeCloseTo(19.5 / 6.5, 9);
    expect(paceOf([2], 0.25)).toBeCloseTo(8, 9);
    expect(paceOf([], 0.5)).toBeNull();
    expect(paceOf([5], 0)).toBeNull();
  });
});

describe("the text of the pool", () => {
  it("gives the pace, the share of the pool and the time at which the pool is empty", () => {
    const pool = poolOf(THREE, { now: NOW, budget: B, pace: 0.5 * B });
    expect(poolText(poolSummary(pool))).toBe(
      "The group uses 0.00 B tokens a day: 117% of the weekly pool of 3 accounts (0.00 B). At this pace the pool is empty at 2099-01-07 07:12 UTC. 1 account has no reading that applies. Its capacity can make the pool last longer.",
    );
    expect(poolText({ ...poolSummary(pool), pace: 3.26e9, capacity: 19.45e9, paceShare: 3.26e9 * 7 / 19.45e9, unknown: 0 })).toBe(
      "The group uses 3.26 B tokens a day: 117% of the weekly pool of 3 accounts (19.45 B). At this pace the pool is empty at 2099-01-07 07:12 UTC.",
    );
  });

  it("gives no forecast with no reading or no pace, and says when the pool lasts", () => {
    expect(poolText(poolSummary(poolOf([{ account: "a" }], { now: NOW, budget: B, pace: B })))).toContain("no forecast");
    expect(poolText(poolSummary(poolOf(THREE, { now: NOW, budget: B, pace: null })))).toBe("The group has no pace, so the pool has no forecast.");
    expect(poolText(poolSummary(poolOf(THREE, { now: NOW, budget: B, pace: 0.01 * B })))).toContain("lasts for the next 7 days");
  });
});

describe("the refusals of the pool", () => {
  it("refuses a time that is not good and two accounts with one id", () => {
    const options = { now: NOW, budget: B, pace: B };
    expect(() => poolOf(THREE, { ...options, now: Number.NaN })).toThrow(new RangeError("The time of the pool needs a number in the range of a date."));
    expect(() => poolOf(THREE, { ...options, weekMs: 0 })).toThrow(new RangeError("The window of an account needs one minute or more."));
    expect(() => poolOf(THREE, { ...options, horizonMs: -1 })).toThrow(new RangeError("The time horizonMs needs a number that is not below 0."));
    expect(() => poolOf(THREE, { ...options, slackMs: Infinity })).toThrow(new RangeError("The time slackMs needs a number that is not below 0."));
    expect(() => poolOf([IN_USE, IN_USE], options)).toThrow(new RangeError("Two accounts of the pool have one id."));
    expect(() => accountsFromReadings([], { now: Number.NaN })).toThrow(RangeError);
    expect(() => accountsFromReadings([], { now: NOW, keepMs: -1 })).toThrow(new RangeError("The time keepMs needs a number that is not below 0."));
  });

  it("limits the steps of the forecast: the horizon has 1000 windows or fewer, and each time is in the range of a date", () => {
    const options = { now: NOW, budget: B, pace: 1 };
    const horizonMs = 1000 * POOL_WEEK_MS;
    expect(poolOf(THREE, { ...options, horizonMs })).toMatchObject({ forecast: "lasts", horizonEnd: NOW + horizonMs });
    expect(() => poolOf(THREE, { ...options, horizonMs: horizonMs + 1 })).toThrow(new RangeError("The horizon of a pool needs 1000 windows or fewer."));
    const last = 8_640_000_000_000_000;
    expect(poolOf([], { ...options, now: last }).horizonEnd).toBe(last + POOL_WEEK_MS);
    expect(() => poolOf([], { ...options, now: last + 1 })).toThrow(new RangeError("The time of the pool needs a number in the range of a date."));
    const reading = { at: NOW, percent: 10, resetsAt: -last };
    expect(poolAccount({ account: "a", reading }, NOW).state).toBe("reset");
    expect(poolAccount({ account: "a", reading: { ...reading, resetsAt: -last - 1 } }, NOW).state).toBe("unknown");
  });

  it("gives no forecast for a budget of 0, and lasts for a horizon of 0", () => {
    expect(poolOf(THREE, { now: NOW, budget: 0, pace: B })).toMatchObject({ forecast: "no-reading", capacity: 0, paceShare: null });
    expect(poolOf(THREE, { now: NOW, budget: B, pace: B, horizonMs: 0 })).toMatchObject({ forecast: "lasts", horizonEnd: NOW });
  });

  it("names the group of the caller in the text", () => {
    const summary = poolSummary(poolOf(THREE, { now: NOW, budget: B, pace: 0.5 * B }));
    expect(poolText(summary, "The team")).toMatch(/^The team uses 0\.00 B tokens a day: 117%/);
    expect(poolText({ ...summary, unknown: 2 })).toContain("2 accounts have no reading that applies.");
  });
});

/** One account of the reference: its tokens and the hour of its next reset. The window has 100 tokens, and the pace is one token in one hour. */
interface Whole {
  readonly left: number;
  readonly reset: number;
}
const WEEK_HOURS = 168;

/** This function drains the accounts hour by hour, with the account that `choose` gives. It gives the hour with no token, or infinity. */
function drainByHour(accounts: readonly Whole[], horizon: number, choose: (open: { left: number; reset: number }[]) => { left: number; reset: number } | undefined): number {
  const tanks = accounts.map((account) => ({ ...account }));
  for (let hour = 0; hour < horizon; hour += 1) {
    for (const tank of tanks) if (tank.reset === hour) Object.assign(tank, { left: 100, reset: hour + WEEK_HOURS });
    const tank = choose(tanks.filter((each) => each.left > 0));
    if (tank === undefined) return hour;
    tank.left -= 1;
  }
  return Infinity;
}

const wholeArb = fc.array(fc.record({ left: fc.integer({ min: 0, max: 60 }), reset: fc.integer({ min: 1, max: WEEK_HOURS }) }), { minLength: 1, maxLength: 3 });
const inputsOf = (accounts: readonly Whole[]): PoolAccountInput[] => accounts.map(({ left, reset }, i) => ({ account: `a${i}`, reading: { at: NOW, percent: 100 - left, resetsAt: NOW + reset * HOUR }, lastUsed: NOW }));
const hourOf = (inputs: readonly PoolAccountInput[], horizon: number): number => ((poolOf(inputs, { now: NOW, budget: 100, pace: 24, horizonMs: horizon * HOUR }).emptyAt ?? Infinity) - NOW) / HOUR;

describe("the properties of the forecast", () => {
  it("gives the empty time of a drain hour by hour, and no other order of the accounts lasts longer", async () => {
    let empty = 0;
    await fc.assert(
      fc.property(wholeArb, fc.integer({ min: 1, max: 3 * WEEK_HOURS }), fc.nat(), (accounts, horizon, seed) => {
        const at = hourOf(inputsOf(accounts), horizon);
        const nearest = drainByHour(accounts, horizon, (open) => open.reduce<(typeof open)[number] | undefined>((best, tank) => (best === undefined || tank.reset < best.reset ? tank : best), undefined));
        if (nearest === Infinity) expect(at).toBe(Infinity);
        else expect(at).toBeCloseTo(nearest, 5);
        const draws = random(seed);
        const other = drainByHour(accounts, horizon, (open) => (open.length === 0 ? undefined : draws.pick(open)));
        expect(other).toBeLessThanOrEqual(nearest);
        if (nearest < Infinity) empty += 1;
      }),
      { numRuns: 300, seed: seedOf("pool drain by hour") },
    );
    expect(empty).toBeGreaterThan(100);
  });

  it("does not depend on the order of the accounts, and one more token does not make it shorter", async () => {
    await fc.assert(
      fc.property(wholeArb, (accounts) => {
        const inputs = inputsOf(accounts);
        const options = { now: NOW, budget: 100, pace: 24 };
        expect(poolOf([...inputs].reverse(), options)).toEqual(poolOf(inputs, options));
        const more = accounts.map((account, i) => (i === 0 ? { ...account, left: Math.min(100, account.left + 1) } : account));
        expect(hourOf(inputsOf(more), WEEK_HOURS)).toBeGreaterThanOrEqual(hourOf(inputs, WEEK_HOURS) - 1e-6);
      }),
      { numRuns: 200, seed: seedOf("pool order") },
    );
  });

  it("gives a key inside the window, and one key for all resets of an account", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 4e12 }), fc.integer({ min: -50, max: 50 }), (at, weeks) => {
        const key = resetKey(at);
        expect(key).toBeGreaterThanOrEqual(0);
        expect(key).toBeLessThan(7 * 24 * 60);
        expect(resetKey(at + weeks * POOL_WEEK_MS)).toBe(key);
      }),
      { numRuns: 300, seed: seedOf("pool reset key") },
    );
    // Ten seconds before the end of a window and its end are the same reset.
    expect(resetKey(5 * POOL_WEEK_MS - 10_000)).toBe(resetKey(5 * POOL_WEEK_MS));
  });
});
