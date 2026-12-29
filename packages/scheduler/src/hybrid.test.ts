import { seedOf } from "@mark1russell7/rigor-generators";
import { dispatchIndex, distinctness, type OutputHashes } from "@mark1russell7/strategy-space";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { SET_TIME, setArb, termArb } from "../test/policy-sets.ts";
import {
  DISPATCH_MEASURES,
  POLICIES,
  POLICY_COMBINATORS,
  POLICY_SPACE,
  POLICY_STAGE,
  emptyState,
  hybridPolicy,
  pickDifference,
  policyRegistry,
  policyTerm,
  replay,
  resolvePolicy,
  resolveTerm,
  stateProblems,
  termProblems,
  termText,
  tick,
  viewMeasure,
  type Job,
  type PolicyChoice,
  type PolicyDefinition,
  type PolicySpec,
  type PolicyTerm,
  type PolicyView,
  type ResolvedPolicy,
  type SchedulerEvent,
  type SchedulerState,
} from "./index.ts";
import { tickWith } from "./tick.ts";

/** This function gives the term of one policy, as data. The constants of this file are made while the file loads, so it does not call `policyTerm`. */
const leaf = (kind: string, params?: PolicySpec["params"]): PolicyTerm => ({
  config: { space: POLICY_SPACE, stages: { [POLICY_STAGE]: params === undefined ? { option: kind } : { option: kind, params } } },
});
const FIFO = leaf("fifo");
const SJF = leaf("shortest-job");
const EDF = leaf("earliest-deadline");
const fallback = (first: PolicyTerm, second: PolicyTerm): PolicyTerm => ({ combinator: "fallback", args: [first, second] });
const sequence = (first: PolicyTerm, second: PolicyTerm): PolicyTerm => ({ combinator: "sequence", args: [first, second] });
const portfolio = (pick: string, ...args: PolicyTerm[]): PolicyTerm => ({ combinator: "portfolio", args, spec: { pick } });
const dispatch = (measure: string, limits: number[], ...args: PolicyTerm[]): PolicyTerm => ({ combinator: "dispatch", args, spec: { measure, limits } });

const states = await fc.sample(setArb, { numRuns: 300, seed: seedOf("hybrid distinctness") });
const inputs = states.map((_, index) => `s${index}`);

/** This function gives the picks of one tick of a state under a resolved policy, as one text. */
const picksOf = (state: SchedulerState, policy: ResolvedPolicy): string => tickWith(state, policy, SET_TIME).picks.map((pick) => pick.job).join(" ");

/** This function gives the view of each pick of one tick of a state under the first-in-first-out policy. */
function viewsOf(state: SchedulerState): PolicyView[] {
  const seen: PolicyView[] = [];
  const fifo = resolvePolicy({ kind: "fifo" }, POLICIES);
  const spy: ResolvedPolicy = {
    definition: {
      kind: "spy",
      params: [],
      next: (view, params) => {
        seen.push(view);
        return fifo.definition.next(view, params);
      },
    },
    params: fifo.params,
  };
  tickWith(state, spy, SET_TIME);
  return seen;
}

/**
 * This function gives the views of the picks of the seeded set. The later picks of a tick see running jobs and blocked jobs.
 * Each test calls it for itself. A constant here runs the tick while the file loads, and then each mutant of the tick starts all tests.
 */
const viewsOfSet = (): PolicyView[] => states.flatMap(viewsOf);

/** This function gives the choice of a resolved policy on a view. */
const choose = (policy: ResolvedPolicy, view: PolicyView): PolicyChoice | null => policy.definition.next(view, policy.params);

/** This function gives the job of a choice, or `null`. */
const jobOf = (choice: PolicyChoice | null): string | null => choice?.job ?? null;

describe("the terms of the hybrid policies (R5)", () => {
  it("has a meaning in a pick for each combinator of the strategy space but the product", () => {
    expect(POLICY_COMBINATORS.map((combinator) => combinator.name).sort()).toEqual(["dispatch", "fallback", "portfolio", "sequence"]);
  });

  it("gives the policy of a config for a term of one config", () => {
    const spec: PolicySpec = { kind: "strict-priority", params: { agingMs: 3_600_000 } };
    const term = policyTerm(spec);
    expect(resolveTerm(term)).toEqual(resolvePolicy(spec, POLICIES));
    for (const state of states.slice(0, 60)) expect(picksOf(state, resolveTerm(term))).toBe(tick(state, spec, SET_TIME).picks.map((pick) => pick.job).join(" "));
  });

  it("gives the same picks after a round trip of a term through a JSON text", async () => {
    await fc.assert(
      fc.property(termArb(3), fc.constantFrom(...states), (term, state) => {
        const back = JSON.parse(JSON.stringify(term)) as unknown;
        expect(back).toEqual(term);
        expect(termProblems(back)).toEqual([]);
        expect(picksOf(state, resolveTerm(back as PolicyTerm))).toBe(picksOf(state, resolveTerm(term)));
      }),
      { numRuns: 150, seed: seedOf("hybrid round trip") },
    );
  });

  it("gives the same picks from a replay of a stored record, with a hybrid that draws", () => {
    const term = sequence(leaf("fair-share"), leaf("lottery"));
    const registry = policyRegistry([...POLICIES.values(), hybridPolicy("share-then-lottery", term)]);
    const job = (id: string, queue: string): Job => ({ id, queue, size: 1, needs: { slot: 1 }, deps: [], priority: 1, affinity: null, since: 0 });
    const tree = { queues: [{ id: "a", share: 2 }, { id: "b", share: 1 }], spill: null };
    const state = emptyState(tree, [{ id: "slot", capacity: 2 }], seedOf("hybrid replay"));
    const events: SchedulerEvent[] = [
      ...["a1", "a2", "a3", "a4"].map((id): SchedulerEvent => ({ type: "submit", at: 0, job: job(id, "a") })),
      ...["b1", "b2", "b3"].map((id): SchedulerEvent => ({ type: "submit", at: 0, job: job(id, "b") })),
      { type: "tick", at: 0 },
      { type: "end", at: 1000, job: "a1" },
      { type: "end", at: 1000, job: "b1" },
      { type: "tick", at: 1000 },
    ];
    const policy = { kind: "share-then-lottery" };
    const first = replay(state, policy, events, registry);
    expect(first.picks.length).toBeGreaterThan(0);
    expect(stateProblems(first.state)).toEqual([]);
    const stored = JSON.parse(JSON.stringify({ state, policy, events, term, picks: first.picks })) as { state: SchedulerState; policy: PolicySpec; events: SchedulerEvent[]; term: PolicyTerm; picks: typeof first.picks };
    const again = policyRegistry([...POLICIES.values(), hybridPolicy("share-then-lottery", stored.term)]);
    expect(pickDifference(stored.picks, replay(stored.state, stored.policy, stored.events, again).picks)).toBeNull();
  });

  it("is the config of one policy as data", () => {
    expect(policyTerm({ kind: "fifo" })).toEqual(FIFO);
    expect(policyTerm({ kind: "multiqueue", params: { agingMs: 0 } })).toEqual(leaf("multiqueue", { agingMs: 0 }));
  });

  it("gives a short text of a term", () => {
    expect(termText(sequence(leaf("fair-share"), EDF))).toBe("sequence(fair-share, earliest-deadline)");
    expect(termText(portfolio("oldest", SJF, EDF))).toBe("portfolio[oldest](shortest-job, earliest-deadline)");
    expect(termText(dispatch("ready", [2], FIFO, leaf("multiqueue", { agingMs: 0 })))).toBe("dispatch[ready: 2](fifo, multiqueue{agingMs=0})");
    expect(resolveTerm(fallback(leaf("backfill"), SJF)).definition.kind).toBe("fallback(backfill{estimate=median, unitMs=1}, shortest-job{estimate=median})");
  });
});

describe("the problems of bad terms (R5)", () => {
  const deep = Array.from({ length: 9 }, (_, index) => index).reduce<PolicyTerm>((term, index) => fallback(term, index % 2 === 0 ? SJF : EDF), FIFO);
  const cases: readonly (readonly [string, unknown, string])[] = [
    ["a value that is not an object", 5, "The term at the root is not an object."],
    ["a term with a config and a combinator", { ...FIFO, combinator: "fallback", args: [] }, "The term at the root has a config and a combinator."],
    ["a term with no config and no combinator", {}, "The term at the root has no config and no combinator."],
    ["an unknown key", { ...FIFO, weight: 1 }, "The term at the root has the unknown key weight."],
    ["arguments that are not a list", { combinator: "fallback", args: FIFO }, "The term at the root has no list of arguments."],
    ["an unknown combinator", { combinator: "race", args: [FIFO, SJF] }, 'The term at the root has the unknown combinator "race".'],
    ["a product", { combinator: "product", args: [FIFO, SJF] }, "The term at the root has the combinator product. A product joins two spaces, so it is not a term of one space."],
    ["an unknown kind", { config: { space: "scheduler-policy", stages: { policy: { option: "random" } } } }, "The config at the root: the stage policy has no option random."],
    ["a bad param", leaf("multiqueue", { agingMs: -1 }), "The config at the root: the param agingMs of the option policy.multiqueue is not in its range: -1 is less than the min 0."],
    ["a bad config inside a term", fallback(FIFO, sequence(SJF, { config: 1 } as unknown as PolicyTerm)), "The config at 1.1: the config is not an object with stages."],
    ["a wrong count of arguments", { combinator: "sequence", args: [FIFO, SJF, EDF] }, "The term sequence at the root has 3 arguments, not 2 to 2."],
    ["the same argument two times", fallback(FIFO, FIFO), "The term fallback at the root has the same argument two times."],
    ["a spec on a sequence", { ...sequence(FIFO, SJF), spec: { pick: "vote" } }, "The term sequence at the root has a spec, but sequence takes no spec."],
    ["a portfolio with no spec", { combinator: "portfolio", args: [FIFO, SJF] }, "The term portfolio at the root has no spec object."],
    ["an unknown pick rule", portfolio("best", FIFO, SJF), 'The term portfolio at the root has the pick rule "best", not one of vote, oldest, priority, deadline.'],
    ["a vote of two arguments", portfolio("vote", FIFO, SJF), "The term portfolio at the root has a vote of 2 arguments, and a vote needs 3 or more."],
    ["a time budget", { ...portfolio("oldest", FIFO, SJF), spec: { pick: "oldest", budgetMs: 5 } }, "The spec at the root has the time budget budgetMs, so the term is not deterministic."],
    ["an unknown measure", dispatch("load", [2], FIFO, SJF), 'The term dispatch at the root has the measure "load", not one of ready, blocked, running, oldest-wait, utilization.'],
    ["limits that decrease", dispatch("ready", [3, 1], FIFO, SJF, EDF), "The term dispatch at the root needs 2 increasing finite limits."],
    ["a term that is too deep", deep, "The term at 0.0.0.0.0.0.0.0.0 is at the depth 9, and the most depth of a term is 8."],
  ];

  it.each(cases)("finds %s", (_, term, problem) => {
    expect(termProblems(term)).toContain(problem);
    expect(() => resolveTerm(term as PolicyTerm)).toThrow(RangeError);
    expect(() => resolveTerm(term as PolicyTerm)).toThrow(problem);
  });

  it("finds no problem in a generated term", async () => {
    await fc.assert(
      fc.property(termArb(4), (term) => {
        expect(termProblems(term)).toEqual([]);
      }),
      { numRuns: 200, seed: seedOf("hybrid good terms") },
    );
  });

  it("throws only a RangeError, and only for a value with problems", async () => {
    // A value of any shape gives problems or a policy. The checks do not throw a TypeError on a strange value.
    const broken = termArb(2).chain((term) => fc.constantFrom<unknown>(term, { ...term, args: 1 }, { combinator: "fallback", args: [term, null] }, { combinator: "sequence", args: [term, { config: { stages: [] } }] }));
    await fc.assert(
      fc.property(fc.oneof(fc.anything(), broken), (value) => {
        const problems = termProblems(value);
        let error: unknown;
        try {
          resolveTerm(value as PolicyTerm);
        } catch (thrown) {
          error = thrown;
        }
        if (problems.length === 0) expect(error).toBeUndefined();
        else expect(error).toBeInstanceOf(RangeError);
      }),
      { numRuns: 300, seed: seedOf("hybrid strange values") },
    );
  });
});

describe("the meaning of each combinator in a pick (R5)", () => {
  it("has views of the seeded set with running jobs and blocked jobs", () => {
    const views = viewsOfSet();
    expect(views.length).toBeGreaterThan(300);
    expect(views.filter((view) => view.running.length > 0 && (view.blocked ?? []).length > 0).length).toBeGreaterThan(30);
    for (const state of states) expect(stateProblems(state)).toEqual([]);
  });

  it("gives the pick of the first argument of a fallback, and the pick of the second when the first gives no job", () => {
    const first = resolvePolicy({ kind: "backfill" }, POLICIES);
    const second = resolvePolicy({ kind: "shortest-job" }, POLICIES);
    const hybrid = resolveTerm(fallback(leaf("backfill"), SJF));
    let refused = 0;
    for (const view of viewsOfSet()) {
      const head = choose(first, view);
      if (head === null) refused += 1;
      expect(jobOf(choose(hybrid, view))).toBe(jobOf(head ?? choose(second, view)));
    }
    expect(refused).toBeGreaterThan(0);
  });

  it("gives the pick of the second argument of a sequence from the queue of the pick of the first", () => {
    const outer = resolvePolicy({ kind: "fair-share" }, POLICIES);
    const inner = resolvePolicy({ kind: "earliest-deadline" }, POLICIES);
    const hybrid = resolveTerm(sequence(leaf("fair-share"), EDF));
    let narrowed = 0;
    for (const view of viewsOfSet()) {
      const queue = view.ready.find((job) => job.id === choose(outer, view)?.job)?.queue;
      const ready = view.ready.filter((job) => job.queue === queue || (view.needed ?? []).includes(job.id));
      if (ready.length < view.ready.length) narrowed += 1;
      const blocked = view.blocked?.filter((job) => job.queue === queue || (view.needed ?? []).includes(job.id));
      expect(jobOf(choose(hybrid, view))).toBe(jobOf(choose(inner, { ...view, ready, blocked })));
    }
    expect(narrowed).toBeGreaterThan(0);
  });

  it("keeps the levels of the first pick of a sequence only for a job of its queue", () => {
    const base = viewsOfSet().find((view) => view.ready.length > 0);
    const model = base?.ready[0];
    if (base === undefined || model === undefined) throw new Error("The seeded set has no view with a ready job.");
    const a1: Job = { ...model, id: "a1", queue: "a", deps: [], parent: undefined };
    const b1: Job = { ...model, id: "b1", queue: "b", deps: [], parent: undefined };
    const top = { queue: "a", target: 1, load: 0, aging: 0 };
    const outer: PolicyDefinition = { kind: "outer", params: [], next: () => ({ job: "a1", levels: [top] }) };
    const inner: PolicyDefinition = { kind: "inner", params: [], next: (view) => ({ job: (view.ready.find((job) => job.id === "b1") ?? view.ready[0] ?? a1).id }) };
    const hybrid = resolveTerm(sequence(leaf("outer"), leaf("inner")), policyRegistry([...POLICIES.values(), outer, inner]));
    expect(choose(hybrid, { ...base, ready: [a1, b1], blocked: [], needed: ["b1"] })).toEqual({ job: "b1", levels: undefined });
    expect(choose(hybrid, { ...base, ready: [a1, b1], blocked: [], needed: [] })).toEqual({ job: "a1", levels: [top] });
  });

  it("gives the text of the canonical form as the kind, so the order of the arguments of a portfolio does not change it", () => {
    const one = resolveTerm(portfolio("oldest", FIFO, SJF, EDF)).definition.kind;
    expect(resolveTerm(portfolio("oldest", EDF, FIFO, SJF)).definition.kind).toBe(one);
    expect(resolveTerm(portfolio("oldest", SJF, EDF, FIFO)).definition.kind).toBe(one);
  });

  it("gives the proposal of the oldest job in a portfolio by the oldest wait, and the first proposal on a tie", () => {
    const parts = [EDF, SJF].map((term) => resolveTerm(term));
    // The canonical order sorts the arguments by their JSON text, so earliest-deadline comes before shortest-job.
    const hybrid = resolveTerm(portfolio("oldest", SJF, EDF));
    for (const view of viewsOfSet()) {
      const proposals = parts.map((part) => jobOf(choose(part, view))).filter((job): job is string => job !== null);
      const since = (id: string): number => view.ready.find((job) => job.id === id)?.since ?? Number.POSITIVE_INFINITY;
      const oldest = proposals.reduce<string | null>((best, job) => (best === null || since(job) < since(best) ? job : best), null);
      expect(jobOf(choose(hybrid, view))).toBe(oldest);
    }
  });

  it("gives the job with the most proposals in a vote", () => {
    const terms = [FIFO, SJF, EDF];
    const parts = terms.map((term) => resolveTerm(term));
    const hybrid = resolveTerm(portfolio("vote", ...terms));
    let majority = 0;
    for (const view of viewsOfSet()) {
      const proposals = parts.map((part) => jobOf(choose(part, view)));
      const counts = new Map<string | null, number>();
      for (const job of proposals) counts.set(job, (counts.get(job) ?? 0) + 1);
      const top = [...counts.entries()].find(([, count]) => count >= 2);
      if (top !== undefined) {
        majority += 1;
        expect(jobOf(choose(hybrid, view))).toBe(top[0]);
      } else {
        // With no majority, the tie goes to the first argument in the canonical order: earliest-deadline.
        expect(jobOf(choose(hybrid, view))).toBe(proposals[2]);
      }
    }
    expect(majority).toBeGreaterThan(0);
  });

  it("gives the pick of the argument that the measure chooses in a dispatch", () => {
    const views = viewsOfSet();
    const parts = [FIFO, SJF, EDF].map((term) => resolveTerm(term));
    for (const measure of DISPATCH_MEASURES) {
      const limits = { ready: [1, 3], blocked: [0, 1], running: [0, 1], "oldest-wait": [3_600_000, 86_400_000], utilization: [0.25, 0.5] }[measure];
      const hybrid = resolveTerm(dispatch(measure, limits, FIFO, SJF, EDF));
      const used = new Set<number>();
      for (const view of views) {
        const index = dispatchIndex(limits, viewMeasure(view, measure));
        used.add(index);
        expect(jobOf(choose(hybrid, view)), `the measure ${measure}`).toBe(jobOf(choose(parts[index] as ResolvedPolicy, view)));
      }
      expect(used.size, `the measure ${measure}`).toBeGreaterThan(1);
    }
  });

  it("gives the measures of a view", () => {
    const job = (id: string, since: number): Job => ({ id, queue: "a", size: 1, needs: { slot: 1 }, deps: [], priority: 1, affinity: null, since });
    const view: PolicyView = {
      now: 10_000,
      tree: { queues: [{ id: "a", share: 1 }], spill: null },
      ready: [job("x", 4000), job("y", 9000)],
      running: [{ job: job("r", 0), start: 0 }],
      ended: [],
      resources: [{ id: "slot", capacity: 4 }, { id: "mem", capacity: 10 }, { id: "none", capacity: 0 }],
      free: { slot: 3, mem: 2 },
      warm: [],
      seed: 1,
      blocked: [job("z", 0)],
    };
    expect(DISPATCH_MEASURES.map((measure) => viewMeasure(view, measure))).toEqual([2, 1, 1, 6000, 0.8]);
    expect(viewMeasure({ ...view, ready: [], blocked: undefined }, "oldest-wait")).toBe(0);
    expect(viewMeasure({ ...view, ready: [], blocked: undefined }, "blocked")).toBe(0);
  });

  it("gives the same picks for each order of the arguments of a portfolio", async () => {
    await fc.assert(
      fc.property(fc.shuffledSubarray([FIFO, SJF, EDF, leaf("strict-priority"), leaf("shortest-remaining")], { minLength: 3, maxLength: 5 }), fc.constantFrom("vote", "oldest", "priority", "deadline"), fc.constantFrom(...states), (args, pick, state) => {
        const reversed = [...args].reverse();
        expect(picksOf(state, resolveTerm(portfolio(pick, ...reversed)))).toBe(picksOf(state, resolveTerm(portfolio(pick, ...args))));
      }),
      { numRuns: 120, seed: seedOf("hybrid portfolio order") },
    );
  });

  it("keeps each pick of a hybrid in the jobs that can start, so the tick takes each pick", async () => {
    await fc.assert(
      fc.property(termArb(3), fc.constantFrom(...viewsOfSet()), (term, view) => {
        const choice = choose(resolveTerm(term), view);
        if (choice !== null) expect(view.ready.map((job) => job.id)).toContain(choice.job);
      }),
      { numRuns: 300, seed: seedOf("hybrid picks are ready") },
    );
  });
});

/** The hybrids of the distinctness gate. Each one gives other picks than each of its parts on the seeded set. */
const CURATED: readonly PolicyTerm[] = [
  sequence(leaf("fair-share"), EDF),
  sequence(leaf("drf"), SJF),
  sequence(leaf("stride"), leaf("strict-priority")),
  fallback(leaf("backfill"), SJF),
  portfolio("oldest", SJF, EDF),
  portfolio("vote", FIFO, SJF, EDF),
  portfolio("deadline", FIFO, SJF),
  dispatch("ready", [2], FIFO, SJF),
  dispatch("utilization", [0.5], SJF, EDF),
  fallback(leaf("backfill"), sequence(leaf("fair-share"), leaf("shortest-remaining"))),
];

/** This function gives each part of a term: its arguments, their arguments, and so on to the configs. */
function partsOf(term: PolicyTerm): PolicyTerm[] {
  return "config" in term ? [] : term.args.flatMap((arg) => [arg, ...partsOf(arg)]);
}

describe("the distinctness of the hybrid policies (R5)", () => {
  /** This function gives the picks of one tick of each state of the set under a term, as one text for each state. */
  const hashesOf = (term: PolicyTerm): OutputHashes => {
    const policy = resolveTerm(term);
    return { id: termText(term), stage: POLICY_STAGE, outputs: Object.fromEntries(states.map((each, index) => [`s${index}`, picksOf(each, policy)])) };
  };

  it.each(CURATED)("gives other picks than each of its parts on at least one state of the seeded set, for %j", (term) => {
    const parts = partsOf(term);
    expect(parts.length).toBeGreaterThan(1);
    const [row] = distinctness(parts.map(hashesOf), [hashesOf(term)], { inputs });
    expect(row).toMatchObject({ verdict: "distinct", sameAs: [], undecided: [] });
  });

  it("gives other picks for each two hybrids of the gate", () => {
    const all = CURATED.map(hashesOf);
    for (const variant of all) {
      const [row] = distinctness(
        all.filter((other) => other.id !== variant.id),
        [variant],
        { inputs },
      );
      expect(row, variant.id).toMatchObject({ verdict: "distinct" });
    }
  });

  it("finds a hybrid that gives the same picks as one of its parts", () => {
    // The first-in-first-out policy gives a job whenever a job can start, so the second argument of this fallback never picks.
    const [row] = distinctness([hashesOf(FIFO), hashesOf(SJF)], [hashesOf(fallback(FIFO, SJF))], { inputs });
    expect(row).toMatchObject({ verdict: "same", sameAs: ["fifo"] });
  });
});

describe("a hybrid in a registry (R5)", () => {
  const term = sequence(leaf("fair-share"), EDF);

  it("gives the picks of its term under its own kind", () => {
    const registry = policyRegistry([...POLICIES.values(), hybridPolicy("deadline-in-share", term)]);
    for (const state of states.slice(0, 80)) {
      expect(tick(state, { kind: "deadline-in-share" }, SET_TIME, registry).picks.map((pick) => pick.job).join(" ")).toBe(picksOf(state, resolveTerm(term)));
    }
  });

  it("refuses a bad term at the time of the definition", () => {
    expect(() => hybridPolicy("bad", fallback(FIFO, FIFO))).toThrow("The term fallback at the root has the same argument two times.");
  });

  it("resolves the configs of a term through the registry of the host", () => {
    const hold: PolicyDefinition = { kind: "hold", params: [], next: () => null };
    const registry = policyRegistry([...POLICIES.values(), hold]);
    expect(termProblems(fallback(leaf("hold"), FIFO))).toEqual(["The config at 0: the stage policy has no option hold."]);
    expect(termProblems(fallback(leaf("hold"), FIFO), registry)).toEqual([]);
    for (const state of states.slice(0, 40)) expect(picksOf(state, resolveTerm(fallback(leaf("hold"), FIFO), registry))).toBe(picksOf(state, resolveTerm(FIFO)));
  });
});
