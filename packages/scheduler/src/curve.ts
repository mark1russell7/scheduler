/**
 * The value curve of a list of jobs that ended, and its derivative. The two parts of the package that show a curve read these functions:
 * `planValue` for one plan, and the entry `/simulate` for each seeded run.
 *
 * - `sumByDay` gives `V(t)`: the sum of the values of the jobs that ended by the time `t`.
 * - `slope` gives the derivative of a series. The velocity is the slope of the curve, and the acceleration is the slope of the velocity.
 *
 * The functions do not round. A caller rounds its result.
 */

/** The milliseconds of one day. */
const DAY_MS = 86_400_000;

/** One job that ends in a plan: its end in milliseconds and its value. */
export interface ShippedValue {
  readonly at: number;
  readonly value: number;
}

/**
 * This function gives the sum of the values at the start and at the end of each day, so the list has `days + 1` entries.
 * A job that ended before the start counts at the start, and a job that ends after the last day adds nothing.
 */
export function sumByDay(shipped: readonly ShippedValue[], start: number, days: number): number[] {
  // The value that each day adds.
  const added = new Array<number>(days + 1).fill(0);
  for (const { at, value } of shipped) {
    const day = Math.max(0, Math.ceil((at - start) / DAY_MS));
    if (day <= days) added[day] = (added[day] ?? 0) + value;
  }
  let sum = 0;
  return added.map((value) => (sum += value));
}

/**
 * This function gives the derivative of a series on a grid of equal steps. Each entry is the change for each step over the window that ends there.
 *
 * - The entry `t` is `(s(t) - s(t - k)) / k`. `k` is the window, or `t` for an entry before the first full window.
 * - The first entry has no step before it, so its slope is 0. The result has the length of the series.
 * - The velocity of a value curve is its slope. The acceleration is the slope of the velocity with the same window.
 *
 * @param series - The values, for example the value curve of a plan with one entry for each day.
 * @param window - The count of steps of the window, a whole number of 1 or more. The default is 1: the change from the entry before.
 * @throws RangeError when the window is not good
 */
export function slope(series: readonly number[], window = 1): number[] {
  if (!(Number.isInteger(window) && window >= 1)) throw new RangeError("The window of a slope needs a whole number of 1 or more.");
  return series.map((value, step) => {
    const k = Math.min(step, window);
    return k === 0 ? 0 : (value - (series[step - k] ?? 0)) / k;
  });
}
