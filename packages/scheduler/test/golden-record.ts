/**
 * The golden record of the multiqueue policy: the picks of the first implementation of the policy.
 *
 * - `cases` has the picks for the seeded inputs of `golden-inputs.ts`, in their order.
 * - `ported` has the picks for each input of the ported test cases, by the hash of the input.
 *
 * A pick that changes is a breaking change of the policy, so do not make the record again from this package.
 * A breaking change of the order updates only the records that it changes, and its changeset tells why.
 */
import { readFileSync } from "node:fs";
import type { MultiqueueInput, MultiqueuePick } from "../src/multiqueue/index.ts";
import { goldenHash, type GoldenRecord } from "./golden-inputs.ts";

/** The content of the file of the record. */
export interface GoldenFile {
  readonly schema: "multiqueue-golden/1";
  readonly seed: number;
  readonly cases: readonly GoldenRecord[];
  readonly ported: Readonly<Record<string, GoldenRecord["picks"]>>;
}

/** The record, read from its file. */
export const GOLDEN: GoldenFile = JSON.parse(readFileSync(new URL("./multiqueue-golden.json", import.meta.url), "utf8")) as GoldenFile;

/** This function gives the picks in the form of the record: the ref, the target, the load and the aging of each pick. */
export function recordForm(picks: readonly MultiqueuePick[]): GoldenRecord["picks"] {
  return picks.map((pick) => [pick.candidate.ref, pick.target, pick.load, pick.aging] as const);
}

/** This function gives the hash of one call of the policy. A call with no limit has the limit `null`. */
export function callHash(input: MultiqueueInput, limit: number): string {
  return goldenHash({ input, limit: Number.isFinite(limit) ? limit : null });
}
