/**
 * The inputs of the golden record of the multiqueue policy. Each input comes from a seed, so the record keeps only
 * the picks and a hash of each input. The data are synthetic.
 */
import { canonicalJson, fnv1a32, random } from "@mark1russell7/rigor-generators";
import type { MultiqueueCandidate, MultiqueueInput } from "../src/multiqueue/index.ts";

/** The seed of the inputs. A new seed needs a new record. */
export const GOLDEN_SEED = 20_261_207;

/** The count of the inputs. */
export const GOLDEN_CASES = 160;

/** One input of the record: the input of the policy and the limit of the picks. The limit `null` is no limit. */
export interface GoldenCase {
  readonly input: MultiqueueInput;
  readonly limit: number | null;
}

/** The record of one input: the hash of the input, and each pick as its ref, target, load and aging. */
export interface GoldenRecord {
  readonly input: string;
  readonly picks: readonly (readonly [ref: string, target: number, load: number, aging: number])[];
}

// A fixed time, so that no input reads the clock.
const NOW = Date.parse("2099-01-05T12:00:00Z");
const HOUR = 3_600_000;
const LETTERS = ["a", "b", "c", "d", "e", "f"];
// Ids that are whole numbers: an object lists such keys before the other keys.
const NUMBERS = ["10", "2", "b", "1", "a", "7"];
const KEYS = ["key/one", "key/two", "key/three"];

/** This function gives the input with the number `index`. */
export function goldenCase(index: number): GoldenCase {
  const r = random(GOLDEN_SEED).fork(`case ${index}`);
  const ids = (r.chance(0.15) ? NUMBERS : LETTERS).slice(0, r.int(1, 6));
  const queues = ids.map((id) => ({ id, share: r.pick([1, 1, 1, 2, 3, 0.5, 2.5]) }));
  const spill = r.chance(0.5) ? r.pick(ids) : null;
  // The weight of each queue in the draw of the candidates. A weight of 0 gives a queue with no candidate.
  const weights = ids.map(() => r.pick([0, 1, 1, 5]));
  if (!weights.some((weight) => weight !== 0)) weights[0] = 1;
  const candidates: MultiqueueCandidate[] = Array.from({ length: r.pick([0, 1, 3, 8, 20, 40]) }, (_, i) => ({
    ref: `job/${i}`,
    // The queue x is not in the list of queues.
    queue: r.chance(0.05) ? "x" : (ids[r.weighted(weights)] ?? "x"),
    priority: r.int(0, 4),
    repo: r.chance(0.4) ? r.pick(KEYS) : null,
    since: NOW - r.int(0, 96) * HOUR - r.int(0, 3) * 420_000,
  }));
  const counts = (values: readonly number[], share: number): Record<string, number> =>
    Object.fromEntries([...ids, "x"].filter(() => r.chance(share)).map((id) => [id, r.pick(values)]));
  // Whole counts, and counts that a caller can give by mistake: parts of 1 and numbers below 0.
  const values = r.chance(0.7) ? [0, 1, 2, 3, 4] : [0, 1, 2, 0.5, 1.25, -1, 3];
  const claims = counts(values, 0.6);
  const served = r.chance(0.6) ? { served: counts(values, 0.5) } : {};
  const warm = KEYS.filter(() => r.chance(0.3));
  const agingMs = r.pick([0, 0, 24 * HOUR, 6 * HOUR, 1000]);
  const overdue = r.chance(0.4) ? { overdue: { afterMs: r.pick([1, 24, 48]) * HOUR, maxPriority: r.int(0, 3) } } : {};
  return { input: { queues, spill, candidates, claims, ...served, warm, now: NOW, agingMs, ...overdue }, limit: r.pick([null, null, 1, 2, 5, 12]) };
}

/** This function gives the hash of an input. The test compares it with the record, so a change of the generator shows. */
export function goldenHash(item: GoldenCase): string {
  return fnv1a32(canonicalJson(item)).toString(16).padStart(8, "0");
}
