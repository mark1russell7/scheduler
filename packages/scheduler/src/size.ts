/**
 * The size of a job: one number, or a law of sizes. The unit is the choice of the caller, for example milliseconds
 * of work or tokens.
 */
import { distributionOf, random, remainderQuantile, type DistributionSpec } from "@mark1russell7/rigor-generators";

/**
 * The size of a job. A number is a known size. A law is a `DistributionSpec` of `@mark1russell7/rigor-generators`.
 * The family `recorded` holds measured sizes, for example the quantiles of earlier jobs of the same kind.
 */
export type JobSize = number | DistributionSpec;

/** This function gives the problem of the measured values of a law, or `undefined`. A size is not below 0. */
function recordedProblem(spec: DistributionSpec): string | undefined {
  if (spec.family === "recorded") return spec.values.every((value) => value >= 0) ? undefined : "a recorded size is below 0";
  if (spec.family === "mixture") {
    for (const { part } of spec.parts) {
      const problem = recordedProblem(part);
      if (problem !== undefined) return problem;
    }
  }
  return undefined;
}

/**
 * This function gives the problem of a size, or `undefined` for a good size.
 * A number is good when it is finite and not below 0. A law is good when `distributionOf` accepts it.
 */
export function sizeProblem(size: JobSize): string | undefined {
  if (typeof size === "number") return Number.isFinite(size) && size >= 0 ? undefined : `${size} is not a finite number of 0 or more`;
  if (typeof size !== "object" || size === null) return "the size is not a number or a law";
  try {
    // A family that the package does not know gives no law.
    const law = distributionOf(size, random(0)) as unknown;
    if (law === undefined) return `the family ${String((size as { readonly family?: unknown }).family)} is not a known law`;
  } catch (error) {
    // The text of the problem has no full stop, because the caller puts it in a sentence.
    if (error instanceof RangeError) return error.message.replace(/\.$/, "");
    // A law from JSON can lack a field. The read of such a field gives a TypeError.
    if (error instanceof TypeError) return "the law lacks a field or has a field of a wrong type";
    throw error;
  }
  return recordedProblem(size);
}

/**
 * This function gives the quantile of a size. A number is its own quantile at each probability.
 *
 * @param size - The size of a job.
 * @param p - The probability, from 0 to 1. The value 0.5 gives the median.
 * @param seed - The seed that fixes each range parameter of a law. A law with no range does not read it.
 * @throws RangeError when the law or the probability is not good
 */
export function sizeQuantile(size: JobSize, p: number, seed: number = 0): number {
  if (typeof size === "number") return size;
  return distributionOf(size, random(seed)).quantile(p);
}

/**
 * This function gives a quantile of the rest of a size after a part of the work is done. The rest of a law is the law
 * of the sizes above the done part, less that part. `remainderQuantile` of `@mark1russell7/rigor-generators` gives it.
 *
 * - A number gives the number less the done part, and not below 0.
 * - With no done part, the result is the quantile of `sizeQuantile`.
 * - A done part above each size of the law gives the rest 0.
 * - At the probability 0, the rest of a list of measured sizes is the distance to the next size above the done part.
 *
 * @param size - The size of a job.
 * @param done - The part of the size that is done.
 * @param p - The probability, from 0 to 1. The value 0.5 gives the median of the rest.
 * @param seed - The seed that fixes each range parameter of a law. A law with no range does not read it.
 * @throws RangeError when the law or the probability is not good
 */
export function sizeRemaining(size: JobSize, done: number, p: number, seed: number = 0): number {
  if (typeof size === "number") return Math.max(0, size - Math.max(0, done));
  const law = distributionOf(size, random(seed));
  if (!(done > 0)) return law.quantile(p);
  // The home function refuses a done part with no end. Each size is below it, so the rest is 0.
  return done === Number.POSITIVE_INFINITY ? 0 : remainderQuantile(law, done, p);
}
