/**
 * The affinity term of a pick, and the rule of a parent session for a group of jobs.
 *
 * - A warm session holds a context of `held` tokens. The next job needs the part `needed` of it. The share comes from the
 *   overlap of the sets of files of the session and of the job.
 * - A fresh session writes the needed part one time, and then reads on average the share `spread` of it at each call.
 *   The value 1 means that it reads all of the part at its start. The value 0.5 means that it builds the part evenly.
 * - A warm session writes nothing again, but it reads all of its context at each call.
 * - So a continue pays when `held / needed < (write / read) / calls + spread`.
 * - A parent holds the shared files of a group. Each child forks from it and reads the parent context from the cache.
 *   So `k` children with the same terms pay when `parent / needed < (calls·spread + write / read) / (calls + (write / read) / k)`.
 */
import { stronglyConnectedComponents } from "@mark1russell7/collections/graph";
import { checkWeights, type ContextWeights } from "./episode.ts";

/** The overlap of the files that a session holds and the files that a job needs. */
export interface FileOverlap {
  /** The count of the different files that the session holds. */
  readonly held: number;
  /** The count of the different files that the job needs. */
  readonly needed: number;
  /** The count of the files in the two sets. */
  readonly shared: number;
  /** The share of the held files that the job needs, from 0 to 1. With no held file, it is 0. */
  readonly heldShare: number;
  /** The share of the needed files that the session holds, from 0 to 1. With no needed file, it is 0. */
  readonly neededShare: number;
}

/** This function gives the overlap of two sets of files. Each set counts a file one time. */
export function fileOverlap(held: Iterable<string>, needed: Iterable<string>): FileOverlap {
  const heldSet = new Set(held);
  const neededSet = new Set(needed);
  let shared = 0;
  for (const file of neededSet) if (heldSet.has(file)) shared += 1;
  return {
    held: heldSet.size,
    needed: neededSet.size,
    shared,
    heldShare: heldSet.size === 0 ? 0 : shared / heldSet.size,
    neededShare: neededSet.size === 0 ? 0 : shared / neededSet.size,
  };
}

/** The terms of the context gain of one job in one warm session. */
export interface ContinueTerms {
  readonly weights: ContextWeights;
  /** The calls of the job. */
  readonly calls: number;
  /** The tokens of context that the warm session holds. */
  readonly held: number;
  /** The tokens of the held context that the job needs. */
  readonly needed: number;
  /** The mean share of the needed part that a fresh session holds over its calls, from 0 to 1. */
  readonly spread: number;
}

function nonNegative(value: number, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new RangeError(`The ${name} must be a finite number of 0 or more.`);
  return value;
}

function unitShare(value: number, name: string): number {
  nonNegative(value, name);
  if (value > 1) throw new RangeError(`The ${name} must be a number from 0 to 1.`);
  return value;
}

function writeOverRead(weights: ContextWeights): number {
  checkWeights(weights);
  if (weights.read === 0) throw new RangeError("The read weight must be more than 0 for a threshold.");
  return weights.write / weights.read;
}

/**
 * This function gives the threshold of a continue: `(write / read) / calls + spread`. A continue pays when `held / needed`
 * is less than this value. With 0 calls, the threshold is infinite.
 *
 * @throws RangeError for a read weight of 0, or a term that is not in its range.
 */
export function continueThreshold(weights: ContextWeights, calls: number, spread: number): number {
  const ratio = writeOverRead(weights);
  nonNegative(calls, "count of calls");
  unitShare(spread, "spread");
  return calls === 0 ? Number.POSITIVE_INFINITY : ratio / calls + spread;
}

/**
 * This function gives the cost that a continue saves over a fresh session that builds the needed part:
 * `write·needed + spread·needed·calls·read − calls·held·read`. A positive value is a gain of the continue.
 *
 * @throws RangeError for a term that is not a finite number of 0 or more, or a spread above 1.
 */
export function continueGain(terms: ContinueTerms): number {
  checkWeights(terms.weights);
  const calls = nonNegative(terms.calls, "count of calls");
  const held = nonNegative(terms.held, "held context");
  const needed = nonNegative(terms.needed, "needed context");
  const spread = unitShare(terms.spread, "spread");
  const { read, write } = terms.weights;
  return write * needed + spread * needed * calls * read - calls * held * read;
}

/**
 * This function gives the threshold of a parent for `children` children with the same terms:
 * `(calls·spread + write / read) / (calls + (write / read) / children)`. A parent pays when `parent / needed` is less than this value.
 *
 * @throws RangeError for a count of children that is not an integer of 1 or more, or a term that is not in its range.
 */
export function forkThreshold(weights: ContextWeights, calls: number, spread: number, children: number): number {
  const ratio = writeOverRead(weights);
  nonNegative(calls, "count of calls");
  unitShare(spread, "spread");
  if (!Number.isInteger(children) || children < 1) throw new RangeError("The count of children must be an integer of 1 or more.");
  return (calls * spread + ratio) / (calls + ratio / children);
}

/** One child of a parent: its calls, and the tokens of the parent context that it needs. */
export interface ForkChild {
  readonly calls: number;
  readonly needed: number;
}

/**
 * This function gives the cost that a parent saves over fresh children. The gain is the fresh cost of each child, less the
 * write of the parent. It also subtracts the cached reads of the parent context by each child. A positive value is a gain.
 *
 * @throws RangeError for a term that is not a finite number of 0 or more, or a spread above 1.
 */
export function forkGain(weights: ContextWeights, parent: number, children: readonly ForkChild[], spread: number): number {
  checkWeights(weights);
  nonNegative(parent, "parent context");
  unitShare(spread, "spread");
  const { read, write } = weights;
  let gain = -write * parent;
  for (const child of children) {
    const calls = nonNegative(child.calls, "count of calls");
    const needed = nonNegative(child.needed, "needed context");
    gain += write * needed + spread * needed * calls * read - calls * parent * read;
  }
  return gain;
}

/** One candidate job of a pick, in the order of the policy. */
export interface AffinityCandidate {
  readonly id: string;
  /**
   * The band of the candidate in the order of the policy. The affinity term can change the order only in the first run of
   * candidates with the band of the first candidate.
   */
  readonly band: number | string;
  /** The calls of the job. */
  readonly calls: number;
  /** The files that the job needs. */
  readonly files: readonly string[];
}

/** The warm session of a pick. */
export interface AffinitySession {
  /** The tokens of context that the session holds. */
  readonly context: number;
  /** The files that the session holds. */
  readonly files: readonly string[];
}

/** The options of the affinity term. */
export interface AffinityOptions {
  readonly weights: ContextWeights;
  /** The mean share of the needed part that a fresh session holds over its calls, from 0 to 1. */
  readonly spread: number;
  /** The largest count of candidates of the first band that the term looks at. The default is all of them. */
  readonly window?: number | undefined;
}

/** One candidate with its affinity term. */
export interface AffinityRank {
  readonly id: string;
  /** The place of the candidate in the order of the policy, from 0. */
  readonly place: number;
  /** The share of the held files that the job needs. */
  readonly share: number;
  /** The tokens of the held context that the job needs: the context of the session times the share. */
  readonly needed: number;
  /** The cost that a continue saves for this job. A positive value is a gain. */
  readonly gain: number;
  /** It is `true` when the term moved the candidate before a candidate of the policy order. */
  readonly moved: boolean;
}

/**
 * This function orders the candidates of a pick for one warm session. In the first run of the first band, up to the window,
 * a candidate with a larger gain comes first. Each other candidate keeps its place, so the term does not change the policy
 * across bands. On a tie, the order of the policy holds.
 *
 * @throws RangeError for a window that is not an integer of 1 or more, or a term that is not in its range.
 */
export function affinityOrder(candidates: readonly AffinityCandidate[], session: AffinitySession, options: AffinityOptions): AffinityRank[] {
  const window = options.window ?? candidates.length;
  if (candidates.length > 0 && (!Number.isInteger(window) || window < 1)) throw new RangeError("The window must be an integer of 1 or more.");
  nonNegative(session.context, "context of the session");
  const ranks = candidates.map((candidate, place): AffinityRank => {
    const share = fileOverlap(session.files, candidate.files).heldShare;
    const needed = session.context * share;
    const gain = continueGain({ weights: options.weights, calls: candidate.calls, held: session.context, needed, spread: options.spread });
    return { id: candidate.id, place, share, needed, gain, moved: false };
  });
  let run = 0;
  const first = candidates[0]?.band;
  while (run < candidates.length && run < window && candidates[run]?.band === first) run += 1;
  const head = ranks.slice(0, run).sort((a, b) => b.gain - a.gain || a.place - b.place);
  const ordered = head.map((rank, index): AffinityRank => ({ ...rank, moved: rank.place > index }));
  return [...ordered, ...ranks.slice(run)];
}

/** One job of the group rule. */
export interface GroupJob {
  readonly id: string;
  readonly calls: number;
  readonly files: readonly string[];
}

/** The options of the group rule. */
export interface ParentOptions {
  readonly weights: ContextWeights;
  /** The mean share of the needed part that a fresh child holds over its calls, from 0 to 1. */
  readonly spread: number;
  /** The tokens of each file. A file that the map does not name has the tokens `fileTokens`. */
  readonly tokens?: Readonly<Record<string, number>> | undefined;
  /** The tokens of a file that the map does not name. */
  readonly fileTokens: number;
  /** The least count of shared files that joins two jobs in one group. The default is 1. */
  readonly minShared?: number | undefined;
  /** The largest context of a lean parent, in tokens. A larger parent gives no parent. With no value, there is no limit. */
  readonly budget?: number | undefined;
}

/** The plan of one group: its jobs, the files and the context of its parent, the gain, and the decision. */
export interface ParentPlan {
  readonly jobs: readonly string[];
  /** The files that two jobs of the group or more need, in their order of first use. */
  readonly files: readonly string[];
  /** The tokens of the parent context. */
  readonly context: number;
  /** The cost that the parent saves over fresh children. */
  readonly gain: number;
  /** It is `parent` when the group gets a parent. Else it gives the reason: `over budget` or `no gain`. */
  readonly decision: "parent" | "over budget" | "no gain";
}

/**
 * This function gives the groups of jobs that share files, and the plan of a parent for each group of two jobs or more.
 *
 * - Two jobs with `minShared` shared files or more are in one group. A group is a connected part of that graph.
 * - The parent holds the files that two jobs of the group or more need. Each child needs the parent files that it names.
 * - A group gets a parent when the parent fits the budget and its gain is more than 0.
 * - The groups come in the order of their first job in the input.
 *
 * @throws RangeError for two jobs with one id, or a term that is not in its range.
 */
export function parentPlans(jobs: readonly GroupJob[], options: ParentOptions): ParentPlan[] {
  checkWeights(options.weights);
  unitShare(options.spread, "spread");
  nonNegative(options.fileTokens, "tokens of a file");
  const minShared = options.minShared ?? 1;
  if (!Number.isInteger(minShared) || minShared < 1) throw new RangeError("The least count of shared files must be an integer of 1 or more.");
  const ids = jobs.map((job) => job.id);
  if (new Set(ids).size !== ids.length) throw new RangeError("Each job of the group rule must have its own id.");
  const sets = new Map(jobs.map((job) => [job.id, new Set(job.files)] as const));
  const edges = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (let i = 0; i < jobs.length; i += 1) {
    for (let j = i + 1; j < jobs.length; j += 1) {
      const a = jobs[i] as GroupJob;
      const b = jobs[j] as GroupJob;
      if (fileOverlap(sets.get(a.id) ?? [], sets.get(b.id) ?? []).shared >= minShared) {
        edges.get(a.id)?.push(b.id);
        edges.get(b.id)?.push(a.id);
      }
    }
  }
  const order = new Map(ids.map((id, index) => [id, index]));
  const groups = stronglyConnectedComponents(ids, (id) => edges.get(id) ?? [])
    .map((group) => [...group].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)))
    .filter((group) => group.length >= 2)
    .sort((a, b) => (order.get(a[0] as string) ?? 0) - (order.get(b[0] as string) ?? 0));
  const tokensOf = (file: string): number => {
    const value = options.tokens?.[file];
    return value === undefined ? options.fileTokens : nonNegative(value, `tokens of the file ${file}`);
  };
  const byId = new Map(jobs.map((job) => [job.id, job]));
  return groups.map((group): ParentPlan => {
    const uses = new Map<string, number>();
    for (const id of group) for (const file of sets.get(id) ?? []) uses.set(file, (uses.get(file) ?? 0) + 1);
    const files = [...uses].filter(([, count]) => count >= 2).map(([file]) => file);
    const parentSet = new Set(files);
    const context = files.reduce((sum, file) => sum + tokensOf(file), 0);
    const children = group.map((id): ForkChild => {
      const needed = [...(sets.get(id) ?? [])].filter((file) => parentSet.has(file)).reduce((sum, file) => sum + tokensOf(file), 0);
      return { calls: (byId.get(id) as GroupJob).calls, needed };
    });
    const gain = forkGain(options.weights, context, children, options.spread);
    const overBudget = options.budget !== undefined && context > nonNegative(options.budget, "budget of a parent");
    return { jobs: group, files, context, gain, decision: overBudget ? "over budget" : gain > 0 ? "parent" : "no gain" };
  });
}
