/**
 * The pace of a meter: how many units of a resource can run at once, so that an account with a meter lasts its window.
 *
 * - An account has a meter that goes from 0 to 100 points in a window, for example a week. Each unit that runs uses points.
 * - `pacePlan` compares the meter with the part of the window that is gone. The count goes down when the use is ahead, and up when it is behind.
 * - The readings of the meter measure the use of one unit in points for each hour. With a measure, the count is the largest count that lasts.
 * - `paceEvent` gives the count as the capacity of a resource of the engine. Thus the tick holds the count, and no caller counts again.
 *
 * The rule is data: its params have ranges and defaults. The module is pure. The readings and the time come from the caller.
 */
import { paramProblem, type SpaceParam } from "@mark1russell7/strategy-space";
import type { FactEvent } from "./replay.ts";

const HOUR_MS = 3_600_000;

/** The params of the pace rule. */
export interface PaceRule {
  /** The count of units with no measure and no earlier count. */
  readonly start: number;
  /** The smallest count while the meter is below `stopAt`. */
  readonly min: number;
  /** The largest count. */
  readonly max: number;
  /** The points of the meter at which no unit starts. The pace goes to this value at the end of the window. */
  readonly stopAt: number;
  /** The points that the use can be ahead or behind before the count changes. Only the rule with no measure reads it. */
  readonly band: number;
  /** The unit hours that the readings must have before the measure counts. */
  readonly measureHours: number;
}

/** The range and the default of each param of the pace rule. */
export const PACE_PARAMS: readonly SpaceParam[] = [
  { name: "start", kind: "int", min: 0, max: 1000, default: 2 },
  { name: "min", kind: "int", min: 0, max: 1000, default: 1 },
  { name: "max", kind: "int", min: 0, max: 1000, default: 8 },
  { name: "stopAt", kind: "real", min: 1, max: 100, default: 97 },
  { name: "band", kind: "real", min: 0, max: 50, default: 3 },
  { name: "measureHours", kind: "real", min: 0, max: 8760, default: 24 },
];

/** One reading of the meter. */
export interface PaceReading {
  /** The time of the reading, in milliseconds. */
  readonly at: number;
  /** The points of the meter, from 0 to 100. */
  readonly used: number;
  /** The mean count of the units that ran from the reading before this one to this reading. */
  readonly units: number;
}

/** The input of the pace rule. */
export interface PaceInput {
  /** The window of the meter, in milliseconds. The meter is 0 at its start. */
  readonly window: { readonly start: number; readonly end: number };
  /** The time of the plan, in milliseconds. It is in the window. */
  readonly now: number;
  /** The readings, in the order of their times. Readings of an earlier window help the measure. */
  readonly readings: readonly PaceReading[];
  /** The count of units at this time, or `null` for a new account. */
  readonly units: number | null;
  /** The params of the rule. A param with no value gets its default. */
  readonly rule?: Partial<PaceRule> | undefined;
}

/**
 * The basis of a count:
 *
 * - `stop`: the meter is at `stopAt`, so the count is 0.
 * - `measure`: the count comes from the measured use of one unit.
 * - `band`: there is no measure, so the count goes one step down or up when the use leaves the band.
 */
export type PaceBasis = "stop" | "measure" | "band";

/** The count of the units and the facts that gave it. */
export interface PacePlan {
  /** The count of the units that can run at once. */
  readonly count: number;
  readonly basis: PaceBasis;
  /** The points of the last reading of the window, or 0 with no reading in the window. */
  readonly used: number;
  /** The part of the window that is gone, from 0 to 1. */
  readonly gone: number;
  /** The points of the use that are ahead of the pace. A negative value is behind the pace. */
  readonly lead: number;
  /** The measured points that one unit uses in one hour, or `null` with no measure. */
  readonly perUnitHour: number | null;
  /** The points of the meter at the end of the window with this count, or `null` with no measure. */
  readonly forecast: number | null;
}

/** This function gives the rule with a value for each param. */
function ruleOf(given: Partial<PaceRule> | undefined): PaceRule {
  const value = (name: keyof PaceRule): number => given?.[name] ?? (PACE_PARAMS.find((param) => param.name === name)?.default as number);
  return { start: value("start"), min: value("min"), max: value("max"), stopAt: value("stopAt"), band: value("band"), measureHours: value("measureHours") };
}

/** This function gives the problems of an input of the pace rule. An empty list tells that the input is good. */
export function paceProblems(input: PaceInput): string[] {
  const problems: string[] = [];
  const names = new Set(PACE_PARAMS.map((param) => param.name));
  for (const key of Object.keys(input.rule ?? {})) if (!names.has(key)) problems.push(`The pace rule has no param ${key}.`);
  const rule = ruleOf(input.rule);
  for (const param of PACE_PARAMS) {
    const problem = paramProblem(param, rule[param.name as keyof PaceRule]);
    if (problem !== undefined) problems.push(`The param ${param.name} of the pace rule is not in its range: ${problem}.`);
  }
  if (!(rule.min <= rule.max)) problems.push("The param min of the pace rule is above max.");
  const { start, end } = input.window;
  if (!(Number.isFinite(start) && Number.isFinite(end) && start < end)) problems.push("The window needs a start before its end.");
  else if (!(input.now >= start && input.now < end)) problems.push("The time of the plan is not in the window.");
  if (input.units !== null && !(Number.isFinite(input.units) && input.units >= 0)) problems.push("The count of units needs a number that is not below 0.");
  let before = Number.NEGATIVE_INFINITY;
  for (const [index, reading] of input.readings.entries()) {
    if (!(Number.isFinite(reading.at) && reading.at > before)) problems.push(`The reading ${index} is not after the reading before it.`);
    if (!(reading.at <= input.now)) problems.push(`The reading ${index} is after the time of the plan.`);
    if (!(reading.used >= 0 && reading.used <= 100)) problems.push(`The reading ${index} needs a use from 0 to 100.`);
    if (!(Number.isFinite(reading.units) && reading.units >= 0)) problems.push(`The reading ${index} needs a count of units that is not below 0.`);
    before = reading.at;
  }
  return problems;
}

/** This function gives the measured points of one unit in one hour, or `null` when the readings have too few unit hours. */
function measured(readings: readonly PaceReading[], measureHours: number): number | null {
  let points = 0;
  let hours = 0;
  for (const [index, reading] of readings.entries()) {
    const before = readings[index - 1];
    // A lower value tells that the meter started again between the two readings, so the pair measures nothing.
    if (before === undefined || reading.used < before.used) continue;
    points += reading.used - before.used;
    hours += (reading.units * (reading.at - before.at)) / HOUR_MS;
  }
  return hours > 0 && hours >= measureHours ? points / hours : null;
}

/** This function puts a count into the limits of the rule. */
function inLimits(count: number, rule: PaceRule): number {
  return Math.min(rule.max, Math.max(rule.min, count));
}

/**
 * This function gives the count of units that lasts to the end of the window.
 * The count does not go up when the meter goes up and the other facts stay.
 *
 * @throws RangeError when the input has a problem
 */
export function pacePlan(input: PaceInput): PacePlan {
  const problems = paceProblems(input);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  const rule = ruleOf(input.rule);
  const { start, end } = input.window;
  const last = input.readings.at(-1);
  // A reading before the window tells nothing about the meter of this window.
  const used = last !== undefined && last.at >= start ? last.used : 0;
  const gone = (input.now - start) / (end - start);
  const lead = used - gone * rule.stopAt;
  const perUnitHour = measured(input.readings, rule.measureHours);
  const hoursLeft = (end - input.now) / HOUR_MS;
  const plan = (count: number, basis: PaceBasis): PacePlan => ({
    count,
    basis,
    used,
    gone,
    lead,
    perUnitHour,
    forecast: perUnitHour === null ? null : used + count * perUnitHour * hoursLeft,
  });
  if (used >= rule.stopAt) return plan(0, "stop");
  // Units that used no points give the largest count, because the quotient is then infinite.
  if (perUnitHour !== null) return plan(inLimits(Math.floor((rule.stopAt - used) / (perUnitHour * hoursLeft)), rule), "measure");
  if (input.units === null) return plan(inLimits(rule.start, rule), "band");
  const step = lead > rule.band ? -1 : lead < -rule.band ? 1 : 0;
  return plan(inLimits(Math.floor(input.units) + step, rule), "band");
}

/**
 * This function gives the count of a plan as an event of the engine: the new capacity of a resource.
 * A job that needs one unit of the resource starts only below the count. A job that runs is not stopped.
 *
 * @param plan - The plan of the pace rule.
 * @param resource - The id of the resource, for example `sessions`.
 * @param at - The time of the event, in milliseconds.
 */
export function paceEvent(plan: PacePlan, resource: string, at: number): FactEvent {
  return { type: "capacity", at, resource, capacity: plan.count };
}
