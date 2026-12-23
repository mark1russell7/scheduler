/**
 * The synthetic fixture of the topology tests, with no variance. Each law is one number, so each run gives the same draws, and
 * each cost has a closed form. The numbers are a worked example. They name no person, no team and no real queue.
 */
import type { ContextTerms, TokenWeights, TopologyInput } from "../src/topology/index.ts";

/** Price units with a 5-minute cache: a read costs 0.05, a write 1.25 and an output 5 of one uncached input token. */
export const PRICE_5M: TokenWeights = { read: 0.05, write: 1.25, output: 5 };

/** Price units with a 1-hour cache: the write costs 2. */
export const PRICE_1H: TokenWeights = { read: 0.05, write: 2, output: 5 };

/** Meter tokens: each token has the weight 1. */
export const METER: TokenWeights = { read: 1, write: 1, output: 1 };

/** The three units of the worked example. */
export const UNITS: Readonly<Record<string, TokenWeights>> = { price5m: PRICE_5M, price1h: PRICE_1H, meter: METER };

/**
 * The context terms of the worked example.
 *
 * - A live session compacts at 217,000 tokens to 105,000 tokens. Each call adds 1,388 tokens and gives 618 output tokens.
 * - A fresh worker starts at 60,000 tokens with 34% in the cache. Each call adds 2,125 tokens and gives 793 output tokens.
 * - A clear keeps 55,000 tokens in the cache and adds 5,000 item tokens. A fork starts from a parent of 60,000 tokens.
 */
export const CONTEXT: ContextTerms = {
  cap: { cap: 217_000, post: 105_000 },
  live: { growth: 1_388, output: 618 },
  worker: { start: 60_000, cached: 0.34, growth: 2_125, output: 793 },
  clear: { fixed: 55_000, item: 5_000 },
  fork: { parent: 60_000, item: 5_000 },
};

/** The sizes of the example and the calls of each size in a live session. */
export const CALLS: Readonly<Record<string, number>> = { small: 30, medium: 67, large: 142 };

/** The input of the worked example: nine items on three repositories in two initiatives, with one chain of three items. */
export const NO_VARIANCE: TopologyInput = {
  items: [
    { id: "a1", size: "small", repository: "alpha", initiative: "one" },
    { id: "a2", size: "medium", repository: "alpha", initiative: "one", deps: ["a1"] },
    { id: "a3", size: "large", repository: "alpha", initiative: "one", deps: ["a2"] },
    { id: "a4", size: "small", repository: "alpha", initiative: "two" },
    { id: "b1", size: "medium", repository: "beta", initiative: "two" },
    { id: "b2", size: "small", repository: "beta", initiative: "two" },
    { id: "c1", size: "large", repository: "gamma", initiative: "one" },
    { id: "c2", size: "medium", repository: "gamma", initiative: "two" },
    { id: "c3", size: "small" },
  ],
  calls: CALLS,
  policies: ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9"],
  units: UNITS,
  context: CONTEXT,
  parents: { callsPerHour: 6, resultTokens: 2_000, keepWarmOutput: 50, cacheLifeMinutes: 5 },
  runner: { price5m: 0, price1h: 0, meter: 0 },
  classes: {
    small: { weight: 0.5, escalation: 0.2, nextWeight: 1 },
    medium: { weight: 1, escalation: 0.1, nextWeight: 2 },
    large: { weight: 1, escalation: 0, nextWeight: 2 },
  },
  speed: { pace: 1, startHours: 0.05, mergeWaitHours: 0.3, idleShare: 0 },
  wip: 9,
  limits: {
    nonWorkers: 3,
    pool: { week: 1_000, workerHour: 1 },
    ci: { day: 1, fixed: 0, scaled: 6, workers: 6, pairShare: 0 },
    starts: { cap: 900, base: 210, perSession: 54.5 },
    memory: { live: 9, free: 5_630, floor: 2_048, perSession: 1_959 },
  },
  headless: { memory: 1_024, startsPerMinute: 30 },
  coordination: { law: { base: 0.3, perSharing: 0.5, overlap: 0.15 }, load: { prsPerHour: 1, openHours: 1 }, prsPerItem: 1, runs: { firstRuns: 2, runMinutes: 6, dollarsPerMinute: 0.006 } },
  runs: 3,
  seed: 7,
};
