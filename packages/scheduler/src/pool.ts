/**
 * The pool of the weekly limits of a group of accounts: the capacity that is left, and the time at which it is empty.
 *
 * - Each account has its own weekly window. So the capacity of the group is the sum of the capacity that is left in each window.
 *   Each reset inside the horizon adds one window.
 * - The last reading of an account gives its percent and its reset. A reading is good until the next use of the account.
 *   Thus an account that has a use after its reading is unknown. An unknown account is not 0% or 100%: the pool leaves it out.
 * - An account whose reset passed with no use after the reset is full again.
 * - The next reset of an account is one week after its last reset.
 * - The forecast drains the pool at one pace. It takes the account with the nearest reset first, so that no capacity
 *   expires that a better order uses. Thus the time at which the pool is empty is the latest time for that pace.
 * - An unknown account can add capacity, so the time is a lower bound when an account is unknown.
 *
 * `pacePlan` is the rule for one account with one meter. The pool is the rule for many accounts.
 * The module is pure. The readings, the pace and the time come from the caller.
 */
import { countOf } from "@mark1russell7/text/english";

/** One day, in milliseconds. */
export const DAY_MS = 86_400_000;
/** The length of the weekly window of an account, in milliseconds. */
export const POOL_WEEK_MS: number = 7 * DAY_MS;
/** The largest clock step between a reading and the record of a use that counts as the same time: 10 minutes. */
export const POOL_SLACK_MS = 600_000;

const MINUTE_MS = 60_000;

/** The last reading of the weekly window of an account. */
export interface WeekReading {
  /** The time of the reading, in milliseconds. */
  readonly at: number;
  /** The used part of the window, from 0 to 100. */
  readonly percent: number;
  /** The time of the reset of the window, in milliseconds. */
  readonly resetsAt: number;
}

/** One account of the pool: its last reading and the time of its last use. */
export interface PoolAccountInput {
  readonly account: string;
  readonly reading?: WeekReading | null | undefined;
  /** The time of the last use of the account, in milliseconds. No value tells that no use is known. */
  readonly lastUsed?: number | null | undefined;
}

/**
 * The state of an account:
 *
 * - `read`: the last reading applies, because the account has no use after it.
 * - `reset`: the reset of the last reading passed, and the account has no use after the reset. So the window is full.
 * - `unknown`: the account has no reading, a bad reading, or a use after the reading. The pool leaves the account out.
 */
export type PoolAccountState = "read" | "reset" | "unknown";

/** One account of the pool with its state. */
export interface PoolAccount {
  readonly account: string;
  readonly state: PoolAccountState;
  /** The part of one window that is left, from 0 to 1, or `null` for an unknown account. */
  readonly left: number | null;
  /** The time of the next reset, or `null` for an unknown account. */
  readonly resetsAt: number | null;
  /** The time of the last reading, or `null` with no reading. */
  readonly readAt: number | null;
}

/** The input of the pool other than the accounts. */
export interface PoolOptions {
  /** The time of the pool, in milliseconds. */
  readonly now: number;
  /** The tokens of one weekly window of one account. All accounts have the same window. */
  readonly budget: number;
  /** The tokens that the accounts use together in one day, or `null` when it is not known. */
  readonly pace: number | null;
  /** The time after `now` that the forecast looks at, in milliseconds. The default is one window, and the limit is 1000 windows. */
  readonly horizonMs?: number | undefined;
  /** The length of the window, in milliseconds. The default is `POOL_WEEK_MS`. */
  readonly weekMs?: number | undefined;
  /** The clock step that counts as the same time, in milliseconds. The default is `POOL_SLACK_MS`. */
  readonly slackMs?: number | undefined;
}

/**
 * The result of the forecast:
 *
 * - `empty`: the pool is empty at `emptyAt`, inside the horizon.
 * - `lasts`: the pool lasts to the end of the horizon at this pace.
 * - `no-pace`: there is no pace, so there is no forecast.
 * - `no-reading`: no account has a reading that applies.
 */
export type PoolForecast = "empty" | "lasts" | "no-pace" | "no-reading";

/** The pool of a group of accounts. */
export interface Pool {
  /** The accounts, in the order of their ids. */
  readonly accounts: readonly PoolAccount[];
  /** The count of the accounts with a reading that applies. */
  readonly known: number;
  readonly unknown: number;
  /** The tokens that are left at `now` in the accounts with a reading that applies. */
  readonly left: number;
  /** The tokens of one week of all accounts: the count of the accounts times the budget of one window. */
  readonly capacity: number;
  /** The tokens that the accounts use together in one day, or `null`. */
  readonly pace: number | null;
  /** The pace of one window divided by the capacity, or `null` with no pace. The value 1 uses the whole pool in each window. */
  readonly paceShare: number | null;
  readonly forecast: PoolForecast;
  /** The time at which the known accounts are empty, or `null` when the forecast is not `empty`. */
  readonly emptyAt: number | null;
  /** The end of the horizon of the forecast. */
  readonly horizonEnd: number;
}

/** The largest horizon of a forecast, in windows. It limits the steps of the drain. */
const MAX_WINDOWS = 1000;

/** The largest time of a `Date`, in milliseconds. A larger number plus one window can be the same number, and then the drain has no end. */
const MAX_TIME_MS = 8_640_000_000_000_000;

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isTime = (value: unknown): value is number => isFiniteNumber(value) && Math.abs(value) <= MAX_TIME_MS;

/** This function gives the problems of the times of a pool. An empty list tells that the times are good. */
function timeProblems(times: { readonly now: number; readonly weekMs: number; readonly spans: Readonly<Record<string, number>> }): string[] {
  const problems: string[] = [];
  if (!isTime(times.now)) problems.push("The time of the pool needs a number in the range of a date.");
  if (!(isFiniteNumber(times.weekMs) && times.weekMs >= MINUTE_MS)) problems.push("The window of an account needs one minute or more.");
  for (const [name, span] of Object.entries(times.spans)) if (!(isFiniteNumber(span) && span >= 0)) problems.push(`The time ${name} needs a number that is not below 0.`);
  return problems;
}

/** This function gives the state, the part that is left and the next reset of one account at `now`. */
export function poolAccount(input: PoolAccountInput, now: number, weekMs: number = POOL_WEEK_MS, slackMs: number = POOL_SLACK_MS): PoolAccount {
  const { account } = input;
  const reading = input.reading ?? null;
  const unknown: PoolAccount = { account, state: "unknown", left: null, resetsAt: null, readAt: reading !== null && isTime(reading.at) ? reading.at : null };
  if (reading === null || !isTime(reading.at) || !isTime(reading.resetsAt) || !(reading.percent >= 0 && reading.percent <= 100)) return unknown;
  // A reading from the future is a fault of a clock.
  if (reading.at > now + slackMs) return unknown;
  const used = isFiniteNumber(input.lastUsed) ? input.lastUsed : Number.NEGATIVE_INFINITY;
  if (reading.resetsAt > now) {
    if (used > reading.at + slackMs) return unknown;
    return { account, state: "read", left: 1 - reading.percent / 100, resetsAt: reading.resetsAt, readAt: reading.at };
  }
  if (used > reading.resetsAt) return unknown;
  const weeks = Math.floor((now - reading.resetsAt) / weekMs) + 1;
  return { account, state: "reset", left: 1, resetsAt: reading.resetsAt + weeks * weekMs, readAt: reading.at };
}

/** One account of the drain: its tokens and its next reset. The drain changes the two values. */
interface Tank {
  left: number;
  next: number;
}

/**
 * This function gives the time at which the accounts are empty at the rate, or `null` when they last to `end`.
 * Each step empties one account or goes to the next reset, so the count of the steps has a limit.
 */
function drain(accounts: readonly PoolAccount[], budget: number, rate: number, now: number, end: number, weekMs: number): number | null {
  const tanks = accounts.map((account): Tank => ({ left: (account.left ?? 0) * budget, next: account.resetsAt ?? Number.POSITIVE_INFINITY }));
  let time = now;
  while (time < end) {
    for (const tank of tanks) {
      if (tank.next > time) continue;
      tank.left = budget;
      tank.next += weekMs;
    }
    let pick: Tank | null = null;
    for (const tank of tanks) if (tank.left > 0 && (pick === null || tank.next < pick.next)) pick = tank;
    if (pick === null) return time;
    const until = tanks.reduce((min, tank) => Math.min(min, tank.next), end);
    const emptied = time + pick.left / rate;
    if (emptied <= until) {
      pick.left = 0;
      time = emptied;
    } else {
      pick.left -= (until - time) * rate;
      time = until;
    }
  }
  return null;
}

/**
 * This function gives the pool of a group of accounts, and the time at which it is empty at the pace.
 * A budget that is not above 0 gives the forecast `no-reading`, and a pace that is not above 0 gives `no-pace`.
 *
 * @throws RangeError when a time is not good, when the horizon is above 1000 windows, or when two accounts have one id
 */
export function poolOf(inputs: readonly PoolAccountInput[], options: PoolOptions): Pool {
  const { now, weekMs = POOL_WEEK_MS, slackMs = POOL_SLACK_MS } = options;
  const horizonMs = options.horizonMs ?? weekMs;
  const problems = timeProblems({ now, weekMs, spans: { horizonMs, slackMs } });
  if (horizonMs > MAX_WINDOWS * weekMs) problems.push(`The horizon of a pool needs ${MAX_WINDOWS} windows or fewer.`);
  if (new Set(inputs.map((input) => input.account)).size < inputs.length) problems.push("Two accounts of the pool have one id.");
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  const horizonEnd = now + horizonMs;
  const budget = isFiniteNumber(options.budget) && options.budget > 0 ? options.budget : 0;
  const accounts = [...inputs].sort((a, b) => (a.account < b.account ? -1 : 1)).map((input) => poolAccount(input, now, weekMs, slackMs));
  const known = accounts.filter((account) => account.state !== "unknown");
  const left = known.reduce((sum, account) => sum + (account.left ?? 0) * budget, 0);
  const capacity = accounts.length * budget;
  const pace = isFiniteNumber(options.pace) && options.pace >= 0 ? options.pace : null;
  const paceShare = pace === null || capacity === 0 ? null : (pace * (weekMs / DAY_MS)) / capacity;
  const base = { accounts, known: known.length, unknown: accounts.length - known.length, left, capacity, pace, paceShare, horizonEnd };
  if (known.length === 0 || budget === 0) return { ...base, forecast: "no-reading", emptyAt: null };
  if (pace === null || pace === 0) return { ...base, forecast: "no-pace", emptyAt: null };
  const emptyAt = drain(known, budget, pace / DAY_MS, now, horizonEnd, weekMs);
  return { ...base, forecast: emptyAt === null ? "lasts" : "empty", emptyAt };
}

/** The options of `accountsFromReadings`. */
export interface PoolReadingsOptions {
  /** The time of the pool, in milliseconds. */
  readonly now: number;
  /** The time of the last use of the account of the newest reading, in milliseconds. */
  readonly lastUse?: number | null | undefined;
  /** An account with no reading in this time is out of the pool, in milliseconds. The default is two windows. */
  readonly keepMs?: number | undefined;
  /** The length of the window, in milliseconds. The default is `POOL_WEEK_MS`. */
  readonly weekMs?: number | undefined;
}

/** This function gives the key of a reset: its minute in the window. All resets of one account have the same key. */
export function resetKey(resetsAt: number, weekMs: number = POOL_WEEK_MS): number {
  const minute = Math.round((((resetsAt % weekMs) + weekMs) % weekMs) / MINUTE_MS);
  // The last half minute of a window rounds up to the first minute of the next window.
  return minute % Math.round(weekMs / MINUTE_MS);
}

/**
 * This function gives the accounts of a pool from a log of readings that names no account.
 *
 * - The weekly reset of each account is at its own time, so the key of the reset tells the account. Its id is `reset-<key>`.
 * - Many programs write the readings. A program that did not run for some time can write a lower percent than the window has.
 *   The window only goes up, so an account gets the highest percent of its newest window.
 *   The time of the reading is the time of the last reading of the account.
 * - The account of the newest reading is the account in use. Its last use is at `lastUse`, so an old reading of it is unknown.
 * - Two accounts with the same reset minute give one key. Then the pool is too small, not too large.
 *
 * @throws RangeError when a time of the options is not good
 */
export function accountsFromReadings(readings: readonly WeekReading[], options: PoolReadingsOptions): PoolAccountInput[] {
  const { now, weekMs = POOL_WEEK_MS } = options;
  const keepMs = options.keepMs ?? 2 * weekMs;
  const problems = timeProblems({ now, weekMs, spans: { keepMs } });
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  const good = readings
    .filter((row) => isTime(row.at) && isFiniteNumber(row.percent) && isTime(row.resetsAt) && row.at >= now - keepMs && row.at <= now + POOL_SLACK_MS)
    .sort((a, b) => a.at - b.at);
  const last = new Map<number, WeekReading>();
  for (const row of good) {
    const key = resetKey(row.resetsAt, weekMs);
    const seen = last.get(key);
    if (seen === undefined || row.resetsAt > seen.resetsAt) last.set(key, { at: row.at, percent: row.percent, resetsAt: row.resetsAt });
    else if (row.resetsAt === seen.resetsAt) last.set(key, { ...seen, at: row.at, percent: Math.max(seen.percent, row.percent) });
    // A reading of an older window comes from a program that did not run for some time. The newer window stays.
    else last.set(key, { ...seen, at: row.at });
  }
  const newest = good.at(-1);
  const live = newest === undefined ? null : resetKey(newest.resetsAt, weekMs);
  return [...last]
    .sort((a, b) => a[0] - b[0])
    .map(([key, reading]): PoolAccountInput => ({
      account: `reset-${key}`,
      reading,
      lastUsed: key === live && isFiniteNumber(options.lastUse) ? Math.max(options.lastUse, reading.at) : reading.at,
    }));
}

/**
 * This function gives the mean tokens of one day, from a list with the tokens of each day. The oldest day is first.
 * The last day is the current day. The value `todayPart`, from 0 to 1, is the past part of that day.
 * With no past time, the function gives `null`.
 */
export function paceOf(days: readonly number[], todayPart: number): number | null {
  if (days.length === 0) return null;
  const part = isFiniteNumber(todayPart) ? Math.min(1, Math.max(0, todayPart)) : 0;
  const time = days.length - 1 + part;
  if (time <= 0) return null;
  return days.reduce((total, value) => total + (isFiniteNumber(value) && value > 0 ? value : 0), 0) / time;
}

/** The numbers of a pool that its text needs. A host can store them and give the text later. */
export interface PoolSummary {
  /** The count of the accounts. */
  readonly accounts: number;
  readonly unknown: number;
  readonly capacity: number;
  readonly pace: number | null;
  readonly paceShare: number | null;
  readonly forecast: PoolForecast;
  readonly emptyAt: number | null;
}

/** This function gives the summary of a pool for `poolText`. */
export function poolSummary(pool: Pool): PoolSummary {
  return { accounts: pool.accounts.length, unknown: pool.unknown, capacity: pool.capacity, pace: pool.pace, paceShare: pool.paceShare, forecast: pool.forecast, emptyAt: pool.emptyAt };
}

const billions = (tokens: number): string => `${(tokens / 1e9).toFixed(2)} B`;
const utcMinute = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * This function gives the text of the pace and the forecast of a pool, for a person.
 *
 * @param pool - The summary of the pool, with the default horizon of one week.
 * @param user - The name of the group that uses the accounts, as the subject of a sentence.
 */
export function poolText(pool: PoolSummary, user: string = "The group"): string {
  const out: string[] = [];
  if (pool.pace !== null && pool.paceShare !== null) {
    out.push(`${user} uses ${billions(pool.pace)} tokens a day: ${Math.round(pool.paceShare * 100)}% of the weekly pool of ${countOf(pool.accounts, "account")} (${billions(pool.capacity)}).`);
  }
  if (pool.forecast === "empty" && pool.emptyAt !== null) out.push(`At this pace the pool is empty at ${utcMinute(pool.emptyAt)}.`);
  else if (pool.forecast === "lasts") out.push("At this pace the pool lasts for the next 7 days.");
  else if (pool.forecast === "no-reading") out.push("No account has a reading that applies, so the pool has no forecast.");
  else out.push(`${user} has no pace, so the pool has no forecast.`);
  if (pool.unknown > 0 && pool.forecast === "empty") out.push(`${countOf(pool.unknown, "account")} ${pool.unknown === 1 ? "has" : "have"} no reading that applies. Its capacity can make the pool last longer.`);
  return out.join(" ");
}
