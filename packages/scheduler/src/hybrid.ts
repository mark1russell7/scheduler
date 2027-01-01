/**
 * Hybrid policies as terms of the combinators of `@mark1russell7/strategy-space`. A term is JSON data: a config of the
 * policy space, or a combinator with its arguments. The registry resolves each config into a policy. The combinator
 * joins the picks of its arguments into one pick.
 *
 * - `sequence`: the first argument chooses a queue with its pick. The second argument chooses the job inside that queue.
 * - `fallback`: the first argument gives the pick. When it gives no job, the second argument gives the pick.
 * - `portfolio`: each argument proposes one job. The pick rule of the spec chooses one of the proposals.
 * - `dispatch`: one measure of the view chooses the argument, by the limits of the spec.
 *
 * Each argument reads the view and the seed of the pick. Thus a part gives the same pick in a hybrid as alone on that view.
 * The tick gates each pick of a hybrid as it gates each other pick. Thus a hybrid keeps the safe order.
 */
import { isRecord } from "@mark1russell7/optional/read";
import { COMBINATORS, canonicalTerm, checkTerm, dispatchIndex, type Combinator, type StrategyTerm } from "@mark1russell7/strategy-space";
import { upperFirst } from "@mark1russell7/text/case";
import type { Job } from "./model.ts";
import { POLICIES } from "./policies.ts";
import {
  POLICY_STAGE,
  policyConfig,
  policyOf,
  historyOf,
  policySpace,
  resolvePolicy,
  type PolicyChoice,
  type PolicyDefinition,
  type PolicyRegistry,
  type PolicySpec,
  type PolicyView,
  type ResolvedPolicy,
} from "./policy.ts";

/** A term of a hybrid policy: a config of the policy space, or a combinator with its arguments and its spec. */
export type PolicyTerm = StrategyTerm;

/** The pick rule of a `portfolio` term. */
export type PortfolioPick = "vote" | "oldest" | "priority" | "deadline";

/**
 * The pick rules of a `portfolio` term, in the field `pick` of its spec.
 *
 * - `vote`: the job with the most proposals. A vote needs 3 or more arguments.
 * - `oldest`: the proposed job that waits longest.
 * - `priority`: the proposed job with the lowest priority number.
 * - `deadline`: the proposed job with the earliest deadline. A job with no deadline comes after each job with a deadline.
 */
export const PORTFOLIO_PICKS: readonly PortfolioPick[] = Object.freeze(["vote", "oldest", "priority", "deadline"]);

/** The measure of a `dispatch` term. */
export type DispatchMeasure = "ready" | "blocked" | "running" | "oldest-wait" | "utilization";

/**
 * The measures of the view that a `dispatch` term reads, in the field `measure` of its spec.
 *
 * - `ready`: the count of the jobs that can start.
 * - `blocked`: the count of the jobs that cannot start, with each dependency complete and the parent running.
 * - `running`: the count of the running jobs, with the earlier picks of the tick.
 * - `oldest-wait`: the longest wait of a job that can start, in milliseconds.
 * - `utilization`: the largest part of the capacity of one resource that the running jobs hold, from 0 to 1.
 */
export const DISPATCH_MEASURES: readonly DispatchMeasure[] = Object.freeze(["ready", "blocked", "running", "oldest-wait", "utilization"]);

/** The most depth of a term. A config has the depth 0, and a combinator has 1 more than its deepest argument. */
export const MAX_TERM_DEPTH: number = 8;

/** The meaning of each combinator in one pick, by the name of the combinator. */
const MEANINGS: Readonly<Record<string, string>> = {
  portfolio: "Each argument proposes one job. The pick rule of the spec chooses one proposal. A tie goes to the first argument in the canonical order.",
  sequence: "The first argument chooses a queue with its pick. The second argument chooses the job from the jobs of that queue.",
  fallback: "The first argument gives the pick. When it gives no job, the second argument gives the pick.",
  dispatch: "One measure of the view chooses the argument. At or below the first limit, the first argument gives the pick, and so on up the limits.",
};

/**
 * The combinators of the hybrid policies: the combinators of `@mark1russell7/strategy-space` with a meaning in one pick.
 * Each one keeps the arity and the spec rule of that package, and its summary tells its meaning in a pick.
 */
export const POLICY_COMBINATORS: readonly Combinator[] = Object.freeze(
  COMBINATORS.flatMap((combinator) => {
    const summary = MEANINGS[combinator.name];
    return summary === undefined ? [] : [{ ...combinator, summary }];
  }),
);

/** This function gives the term of one policy: a config of the policy space. */
export function policyTerm(policy: PolicySpec): PolicyTerm {
  return { config: policyConfig(policy) };
}

/** This function gives the text of the place of a term: `the root`, or the indexes of the arguments, for example `0.1`. */
function placeOf(path: string): string {
  return path === "" ? "the root" : path;
}

/** This function gives the path of the argument `index` of the term at `path`. */
function argPath(path: string, index: number): string {
  return path === "" ? String(index) : `${path}.${index}`;
}

/** This function adds the problems of the form of a term: an object with a config, or a combinator with a list of arguments. */
function formProblems(term: unknown, path: string, depth: number, out: string[]): void {
  const at = placeOf(path);
  if (!isRecord(term)) {
    out.push(`The term at ${at} is not an object.`);
    return;
  }
  if (depth > MAX_TERM_DEPTH) {
    out.push(`The term at ${at} is at the depth ${depth}, and the most depth of a term is ${MAX_TERM_DEPTH}.`);
    return;
  }
  const leaf = Object.hasOwn(term, "config");
  if (leaf === Object.hasOwn(term, "combinator")) {
    out.push(leaf ? `The term at ${at} has a config and a combinator.` : `The term at ${at} has no config and no combinator.`);
    return;
  }
  const keys = leaf ? ["config"] : ["combinator", "args", "spec"];
  for (const key of Object.keys(term)) if (!keys.includes(key)) out.push(`The term at ${at} has the unknown key ${key}.`);
  if (leaf) return;
  if (typeof term["combinator"] !== "string") out.push(`The term at ${at} has a combinator that is not a text.`);
  // The product of the strategy space joins two spaces into one space. It is not a term over the configs of one space.
  if (term["combinator"] === "product") out.push(`The term at ${at} has the combinator product. A product joins two spaces, so it is not a term of one space.`);
  const args = term["args"];
  if (!Array.isArray(args)) {
    out.push(`The term at ${at} has no list of arguments.`);
    return;
  }
  args.forEach((arg: unknown, index) => formProblems(arg, argPath(path, index), depth + 1, out));
}

/** This function adds the problems of the specs of a term that the combinators of the strategy space do not examine. */
function specProblems(term: PolicyTerm, path: string, out: string[]): void {
  if ("config" in term) return;
  const at = placeOf(path);
  const spec: unknown = term.spec;
  if (term.combinator === "portfolio" && isRecord(spec)) {
    for (const key of Object.keys(spec)) if (key !== "pick") out.push(`The term portfolio at ${at} has the unknown spec key ${key}.`);
    const pick = spec["pick"];
    if (!PORTFOLIO_PICKS.some((rule) => rule === pick)) out.push(`The term portfolio at ${at} has the pick rule ${JSON.stringify(pick) ?? "undefined"}, not one of ${PORTFOLIO_PICKS.join(", ")}.`);
    else if (pick === "vote" && term.args.length < 3) out.push(`The term portfolio at ${at} has a vote of ${term.args.length} arguments, and a vote needs 3 or more.`);
  }
  if (term.combinator === "dispatch" && isRecord(spec)) {
    for (const key of Object.keys(spec)) if (key !== "measure" && key !== "limits") out.push(`The term dispatch at ${at} has the unknown spec key ${key}.`);
    const measure = spec["measure"];
    if (typeof measure === "string" && measure !== "" && !DISPATCH_MEASURES.some((each) => each === measure)) {
      out.push(`The term dispatch at ${at} has the measure ${JSON.stringify(measure)}, not one of ${DISPATCH_MEASURES.join(", ")}.`);
    }
  }
  term.args.forEach((arg, index) => specProblems(arg, argPath(path, index), out));
}

/** This function gives a sentence from the detail of a break of the strategy space: a capital first letter and a full stop. */
function sentence(detail: string): string {
  return `${upperFirst(detail)}.`;
}

/**
 * This function gives the problems of a term. An empty list tells that the term is good.
 *
 * - It finds a value that is not a term, an unknown key and a term that is too deep.
 * - It also finds a term with no list of arguments.
 * - The checks of the strategy space find a bad config, an unknown combinator, a bad count of arguments and a bad spec.
 * - They also find a time budget in a spec, and the same argument two times in a `fallback` or a `portfolio`.
 * - It finds an unknown pick rule of a `portfolio`, a vote of 2 arguments and an unknown measure of a `dispatch`.
 *
 * @param term - The term, for example the value of a parsed JSON text.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 */
export function termProblems(term: unknown, registry: PolicyRegistry = POLICIES): string[] {
  const form: string[] = [];
  formProblems(term, "", 0, form);
  if (form.length > 0) return form;
  const good = term as PolicyTerm;
  const problems = checkTerm(policySpace(registry), good, POLICY_COMBINATORS).map((item) => sentence(item.detail));
  specProblems(good, "", problems);
  return problems;
}

/** This function gives one pick of a part of a hybrid. */
type Pick = (view: PolicyView) => PolicyChoice | null;

/** This function gives the text of the params of a config, for example `{agingMs=0}`, or an empty text with no params. */
function paramsText(params: Readonly<Record<string, unknown>> | undefined): string {
  const entries = Object.entries(params ?? {});
  return entries.length === 0 ? "" : `{${entries.map(([key, value]) => `${key}=${String(value)}`).join(", ")}}`;
}

/**
 * This function gives a short text of a term, for example `sequence(fair-share, earliest-deadline)`.
 * A config gives its kind and the params that it sets. The resolved policy of a term has the text of its canonical form as its kind.
 */
export function termText(term: PolicyTerm): string {
  if ("config" in term) {
    const choice = term.config.stages[POLICY_STAGE];
    return choice === undefined || choice === null ? "none" : `${choice.option}${paramsText(choice.params)}`;
  }
  const args = term.args.map(termText).join(", ");
  const spec = term.spec ?? {};
  if (term.combinator === "portfolio") return `portfolio[${String(spec["pick"])}](${args})`;
  if (term.combinator === "dispatch") {
    const limits = Array.isArray(spec["limits"]) ? spec["limits"].map(String).join(", ") : "";
    return `dispatch[${String(spec["measure"])}: ${limits}](${args})`;
  }
  return `${term.combinator}(${args})`;
}

/**
 * This function gives the value of a measure of a `dispatch` term on a view.
 *
 * @param view - The view of one pick.
 * @param measure - The measure, one of `DISPATCH_MEASURES`.
 */
export function viewMeasure(view: PolicyView, measure: DispatchMeasure): number {
  switch (measure) {
    case "ready":
      return view.ready.length;
    case "blocked":
      return view.blocked?.length ?? 0;
    case "running":
      return view.running.length;
    case "oldest-wait":
      return view.ready.reduce((most, job) => Math.max(most, view.now - job.since), 0);
    case "utilization":
      return view.resources.reduce((most, resource) => (resource.capacity > 0 ? Math.max(most, 1 - (view.free[resource.id] ?? 0) / resource.capacity) : most), 0);
  }
}

/**
 * This function gives the pick of a `sequence`. The first part chooses a queue with its pick. The view of the second
 * part has the jobs of that queue, in `ready` and in `blocked`. It also keeps each job that a running job waits for.
 * Thus a second part that holds jobs back does not hold a running tree. The levels of the first pick go with the result.
 * A job of the list `loans` is not in `ready`, so the function finds its queue in `blocked`.
 */
function sequenceOf(outer: Pick, inner: Pick): Pick {
  return (view) => {
    const first = outer(view);
    if (first === null) return null;
    const lent = new Set(view.loans ?? []);
    const queueOf = (id: string): string | undefined => (view.ready.find((job) => job.id === id) ?? (lent.has(id) ? view.blocked?.find((job) => job.id === id) : undefined))?.queue;
    const queue = queueOf(first.job);
    // The tick refuses a job that cannot start, so a first pick outside the ready jobs goes to the tick with no change.
    if (queue === undefined) return first;
    const needed = new Set(view.needed ?? []);
    const inside = (job: Job): boolean => job.queue === queue || needed.has(job.id);
    const blocked = view.blocked?.filter(inside);
    const loans = view.loans === undefined ? {} : { loans: (blocked ?? []).filter((job) => lent.has(job.id)).map((job) => job.id) };
    const second = inner({ ...view, ready: view.ready.filter(inside), blocked, ...loans });
    if (second === null) return null;
    // The levels of the first pick lead to its queue. A needed job of another queue keeps the levels of the second pick.
    const same = queueOf(second.job) === queue;
    return { ...second, levels: same ? (first.levels ?? second.levels) : second.levels };
  };
}

/** This function gives the rank of a proposal of a `portfolio` under a pick rule. The lower rank wins. */
function proposalRank(rule: PortfolioPick, job: Job | undefined, votes: number): number {
  if (job === undefined) return Number.POSITIVE_INFINITY;
  switch (rule) {
    case "vote":
      return -votes;
    case "oldest":
      return job.since;
    case "priority":
      return job.priority;
    case "deadline":
      return job.deadline ?? Number.POSITIVE_INFINITY;
  }
}

/**
 * This function gives the pick of a `portfolio`. Each part proposes one job, and the rule chooses the proposal with
 * the lowest rank. A tie goes to the first part in the canonical order. A part that gives no job makes no proposal.
 */
function portfolioOf(parts: readonly Pick[], rule: PortfolioPick): Pick {
  return (view) => {
    const proposals = parts.flatMap((part) => {
      const choice = part(view);
      return choice === null ? [] : [choice];
    });
    const votes = new Map<string, number>();
    for (const choice of proposals) votes.set(choice.job, (votes.get(choice.job) ?? 0) + 1);
    const lent = new Set(view.loans ?? []);
    const jobs = new Map((lent.size === 0 ? view.ready : [...view.ready, ...(view.blocked ?? []).filter((job) => lent.has(job.id))]).map((job) => [job.id, job]));
    let best: { readonly choice: PolicyChoice; readonly rank: number } | undefined;
    for (const choice of proposals) {
      const rank = proposalRank(rule, jobs.get(choice.job), votes.get(choice.job) ?? 0);
      if (best === undefined || rank < best.rank) best = { choice, rank };
    }
    return best?.choice ?? null;
  };
}

/** This function gives the pick of a `dispatch`. The measure of the view chooses the part, by the limits. */
function dispatchOf(parts: readonly Pick[], measure: DispatchMeasure, limits: readonly number[]): Pick {
  return (view) => parts[dispatchIndex(limits, viewMeasure(view, measure))]?.(view) ?? null;
}

/** This function gives the pick of a good term in its canonical form. */
function compile(term: PolicyTerm, registry: PolicyRegistry): Pick {
  if ("config" in term) {
    const resolved = resolvePolicy(policyOf(term.config), registry);
    return (view) => resolved.definition.next(view, resolved.params);
  }
  const parts = term.args.map((arg) => compile(arg, registry));
  const [first, second] = parts;
  const spec = term.spec ?? {};
  if ((term.combinator === "sequence" || term.combinator === "fallback") && first !== undefined && second !== undefined) {
    return term.combinator === "sequence" ? sequenceOf(first, second) : (view) => first(view) ?? second(view);
  }
  if (term.combinator === "portfolio") return portfolioOf(parts, spec["pick"] as PortfolioPick);
  if (term.combinator === "dispatch") return dispatchOf(parts, spec["measure"] as DispatchMeasure, spec["limits"] as readonly number[]);
  throw new RangeError(`The combinator ${term.combinator} has no meaning in a pick.`);
}

/** This function gives the time for which a term reads an ended record: the longest time of its policies. */
function termHistory(term: PolicyTerm, registry: PolicyRegistry): number {
  if ("config" in term) return historyOf(resolvePolicy(policyOf(term.config), registry));
  return Math.max(...term.args.map((arg) => termHistory(arg, registry)));
}

/**
 * This function gives the policy of a term. Each config of the term resolves through the registry, and each combinator
 * joins the picks of its arguments. A term of one config gives the resolved policy of that config.
 *
 * - The function reads the canonical form of the term. Thus the order of the arguments of a `portfolio` does not change a pick.
 * - The function is pure, and the policy reads only the view. Thus a replay with the same seed gives the same picks.
 *
 * @param term - The term, for example the value of a parsed JSON text.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the term has a problem of `termProblems`
 */
export function resolveTerm(term: PolicyTerm, registry: PolicyRegistry = POLICIES): ResolvedPolicy {
  const problems = termProblems(term, registry);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  const form = canonicalTerm(term, POLICY_COMBINATORS, policySpace(registry));
  if ("config" in form) return resolvePolicy(policyOf(form.config), registry);
  const pick = compile(form, registry);
  const history = termHistory(form, registry);
  return { definition: { kind: termText(form), params: [], next: (view) => pick(view), historyMs: () => history }, params: {} };
}

/**
 * This function gives the definition of a hybrid policy with its own kind. Add it to a registry with `policyRegistry`.
 * Then `tick`, `replay`, `explain` and `forwardRun` take the policy `{ kind }`. The definition has no params.
 *
 * @param kind - The kind of the new policy.
 * @param term - The term of the policy.
 * @param registry - The definitions of the policies of the term. The default has the policies of the package.
 * @throws RangeError when the term has a problem of `termProblems`
 */
export function hybridPolicy(kind: string, term: PolicyTerm, registry: PolicyRegistry = POLICIES): PolicyDefinition {
  const resolved = resolveTerm(term, registry);
  return { kind, params: [], next: (view) => resolved.definition.next(view, resolved.params), historyMs: () => historyOf(resolved) };
}
