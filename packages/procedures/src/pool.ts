/**
 * The procedures of a pool of accounts:
 *
 * - `scheduler.pool` gives the capacity that is left in the weekly windows of a group of accounts, and the time at which it is empty.
 * - `scheduler.poolAccounts` gives the accounts of a pool from a log of readings that names no account.
 *
 * Each procedure uses the plain function of `@mark1russell7/scheduler`. The readings, the pace and the time come from the input.
 */
import { accountsFromReadings, poolOf, type Pool, type PoolAccountInput, type PoolAccountState, type PoolForecast, type PoolOptions, type PoolReadingsOptions, type WeekReading } from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { observed } from "./telemetry.ts";

/** The input of `scheduler.pool`: the accounts and the options of `poolOf`. */
export interface PoolInput extends PoolOptions {
  readonly accounts: readonly PoolAccountInput[];
}

/** The input of `scheduler.poolAccounts`: the readings and the options of `accountsFromReadings`. */
export interface PoolAccountsInput extends PoolReadingsOptions {
  readonly readings: readonly WeekReading[];
}

/** The output of `scheduler.poolAccounts`. The accounts are an input of `scheduler.pool`. */
export interface PoolAccounts {
  readonly accounts: readonly PoolAccountInput[];
}

const readingSchema = z.looseObject({
  at: z.number().describe("The time of the reading, in milliseconds"),
  percent: z.number().describe("The used part of the window, from 0 to 100"),
  resetsAt: z.number().describe("The time of the reset of the window, in milliseconds"),
});

const accountsSchema = z.array(
  z.looseObject({
    account: z.string(),
    reading: readingSchema.nullable().optional(),
    lastUsed: z.number().nullable().optional().describe("The time of the last use of the account, in milliseconds"),
  }),
);

const nowSchema = z.number().describe("The time of the pool, in milliseconds");
const weekSchema = z.number().optional().describe("The length of a window, in milliseconds. The default is one week");

/** The schema of the input of `scheduler.pool`. */
export const poolInputSchema: z.ZodType<PoolInput> = z.strictObject({
  accounts: accountsSchema.describe("The accounts, each with its last reading and its last use"),
  now: nowSchema,
  budget: z.number().describe("The tokens of one window of one account"),
  pace: z.number().nullable().describe("The tokens that the accounts use together in one day, or null when it is not known"),
  horizonMs: z.number().optional().describe("The time that the forecast looks at, in milliseconds. The default is one window, and the limit is 1000 windows"),
  weekMs: weekSchema,
  slackMs: z.number().optional().describe("The clock step that counts as the same time, in milliseconds"),
}) as z.ZodType<PoolInput>;

const STATES = ["read", "reset", "unknown"] as const satisfies readonly PoolAccountState[];
const FORECASTS = ["empty", "lasts", "no-pace", "no-reading"] as const satisfies readonly PoolForecast[];

/** The schema of the output of `scheduler.pool`. */
export const poolOutputSchema: z.ZodType<Pool> = z.looseObject({
  accounts: z.array(
    z.looseObject({ account: z.string(), state: z.enum(STATES), left: z.number().nullable(), resetsAt: z.number().nullable(), readAt: z.number().nullable() }),
  ),
  known: z.number(),
  unknown: z.number(),
  left: z.number().describe("The tokens that are left in the accounts with a reading that applies"),
  capacity: z.number(),
  pace: z.number().nullable(),
  paceShare: z.number().nullable(),
  forecast: z.enum(FORECASTS),
  emptyAt: z.number().nullable().describe("The time at which the pool is empty, in milliseconds"),
  horizonEnd: z.number(),
});

/** The schema of the input of `scheduler.poolAccounts`. */
export const poolAccountsInputSchema: z.ZodType<PoolAccountsInput> = z.strictObject({
  readings: z.array(readingSchema).describe("The log of the readings, with no name of an account"),
  now: nowSchema,
  lastUse: z.number().nullable().optional().describe("The time of the last use of the account of the newest reading, in milliseconds"),
  keepMs: z.number().optional().describe("An account with no reading in this time is out of the pool, in milliseconds"),
  weekMs: weekSchema,
}) as z.ZodType<PoolAccountsInput>;

/** The schema of the output of `scheduler.poolAccounts`. */
export const poolAccountsOutputSchema: z.ZodType<PoolAccounts> = z.looseObject({ accounts: accountsSchema }) as z.ZodType<PoolAccounts>;

/** The procedure `scheduler.pool`: the capacity that is left in a group of accounts, and the time at which it is empty. */
export const schedulerPool: AnyProcedure = createProcedure()
  .path(["scheduler", "pool"])
  .input(poolInputSchema)
  .output(poolOutputSchema)
  .meta({
    description: "Add the capacity that is left in the weekly window of each account, and give the time at which the pool is empty at the pace",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async ({ accounts, ...options }: PoolInput): Promise<Pool> =>
      observed(
        {
          path: ["scheduler", "pool"],
          input: { "scheduler.pool.accounts": accounts.length },
          output: (pool: Pool) => ({ "scheduler.pool.unknown": pool.unknown, "scheduler.pool.left": pool.left, "scheduler.pool.capacity": pool.capacity, "scheduler.pool.empty": Number(pool.forecast === "empty") }),
        },
        () => poolOf(accounts, options),
      ),
  )
  .build();

/** The procedure `scheduler.poolAccounts`: the accounts of a pool from a log of readings that names no account. */
export const schedulerPoolAccounts: AnyProcedure = createProcedure()
  .path(["scheduler", "poolAccounts"])
  .input(poolAccountsInputSchema)
  .output(poolAccountsOutputSchema)
  .meta({
    description: "Find the accounts in a log of weekly readings by the time of their resets, and give the last reading and the last use of each",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async ({ readings, ...options }: PoolAccountsInput): Promise<PoolAccounts> =>
      observed(
        {
          path: ["scheduler", "poolAccounts"],
          input: { "scheduler.pool.readings": readings.length },
          output: (result: PoolAccounts) => ({ "scheduler.pool.accounts": result.accounts.length }),
        },
        () => ({ accounts: accountsFromReadings(readings, options) }),
      ),
  )
  .build();
