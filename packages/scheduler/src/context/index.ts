/**
 * The context plan of a job. The entry has the cost model of an episode and the rule of continue, resume, clear, fork or fresh.
 * It also has the affinity term of a pick and the rule of a parent session for a group of jobs.
 * Each function is pure, and the weights are an input.
 */
export { MAX_EPISODE_CALLS, callCost, checkWeights, cycleCost, episodeCost } from "./episode.ts";
export type { Compaction, CompactionMode, ContextGrowth, ContextWeights, CycleCost, EpisodeStart, EpisodeTerms } from "./episode.ts";
export { CONTEXT_POLICIES, contextPlan, contextPlanByUnit, freshClosedForm } from "./decide.ts";
export type { ClearTerms, ContextPlan, ContextPlanInput, ContextPolicy, ForkTerms, FreshClosedForm, FreshTerms, PolicyCost, UnitPlans, WarmSession } from "./decide.ts";
export { affinityOrder, continueGain, continueThreshold, fileOverlap, forkGain, forkThreshold, parentPlans } from "./affinity.ts";
export type { AffinityCandidate, AffinityOptions, AffinityRank, AffinitySession, ContinueTerms, FileOverlap, ForkChild, GroupJob, ParentOptions, ParentPlan } from "./affinity.ts";
