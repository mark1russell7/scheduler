/**
 * The value curve of one plan, and its rates.
 *
 * - `V(t)` is the sum of the values of the jobs that end by the time `t`.
 * - The velocity of a day is the change of `V` on that day. The acceleration of a day is the change of the velocity.
 *   Both are the `slope` of a series with a window of one day (`curve.ts`).
 * - A plan has one time for each job, for example the end of each pick of `forwardRun`. So its curve has no band.
 *   The entry `/simulate` gives the curve with bands, from many seeded runs.
 *
 * The module is pure. The values and the times come from the caller.
 */
import { slope, sumByDay, type ShippedValue } from "./curve.ts";

/** The largest count of days of a curve: 100 years. */
const MAX_DAYS = 36_500;

/** The input of `planValue`. */
export interface PlanValueInput {
  /** The jobs that end in the plan. */
  readonly shipped: readonly ShippedValue[];
  /** The start of the plan, in milliseconds. */
  readonly start: number;
  /** The count of the days of the curve. */
  readonly days: number;
}

/** The value curve of a plan and its rates, each rounded to a tenth. */
export interface PlanValue {
  /** `V` at the start, and at the end of each day. */
  readonly value: readonly number[];
  /** The change of the value on each day. The first entry is day 1. */
  readonly velocity: readonly number[];
  /** The change of the velocity on each day. The first entry is day 2. */
  readonly acceleration: readonly number[];
}

/** This function rounds a number to a tenth. The sum with 0 turns a negative zero into 0. */
const tenth = (value: number): number => Number(value.toFixed(1)) + 0;

/**
 * This function gives `V` at the start of a plan and at the end of each day, each rounded to a tenth.
 *
 * @param shipped - The jobs that end in the plan.
 * @param start - The start of the plan, in milliseconds.
 * @param days - The count of the days, a whole number from 0 to 36500.
 * @throws RangeError when a time, a value or the count of the days is not good
 */
export function valueCurve(shipped: readonly ShippedValue[], start: number, days: number): number[] {
  if (!Number.isFinite(start)) throw new RangeError("The start of a value curve needs a finite number.");
  if (!(Number.isInteger(days) && days >= 0 && days <= MAX_DAYS)) throw new RangeError(`The days of a value curve need a whole number from 0 to ${MAX_DAYS}.`);
  if (!shipped.every(({ at, value }) => Number.isFinite(at) && Number.isFinite(value))) throw new RangeError("Each job of a value curve needs a finite end and a finite value.");
  return sumByDay(shipped, start, days).map(tenth);
}

/**
 * This function gives the change of each day of a curve, rounded to a tenth: the `slope` with a window of one day.
 * The first entry is day 1, so the list has one entry less.
 */
export function dailyChange(curve: readonly number[]): number[] {
  return slope(curve).slice(1).map(tenth);
}

/**
 * This function gives the value curve of a plan with its velocity and its acceleration.
 *
 * @throws RangeError when a time, a value or the count of the days is not good
 */
export function planValue(input: PlanValueInput): PlanValue {
  const value = valueCurve(input.shipped, input.start, input.days);
  const velocity = dailyChange(value);
  return { value, velocity, acceleration: dailyChange(velocity) };
}
