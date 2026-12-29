import { random, seedOf } from "@mark1russell7/rigor-generators";
import { paramProblem } from "@mark1russell7/strategy-space";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { emptyState, type Job } from "./model.ts";
import { PACE_PARAMS, paceEvent, pacePlan, paceProblems, type PaceInput, type PaceReading } from "./pace.ts";
import { replay, type SchedulerEvent } from "./replay.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = { start: 10 * DAY, end: 17 * DAY };
const at = (days: number): number => WEEK.start + days * DAY;
const plan = (rest: Partial<PaceInput>) => pacePlan({ window: WEEK, now: at(0), readings: [], units: null, ...rest });

describe("the pace rule with no measure", () => {
  it("starts a new account with the default count", () => {
    expect(plan({})).toEqual({ count: 2, basis: "band", used: 0, gone: 0, lead: 0, perUnitHour: null, forecast: null });
  });

  it("goes one step down when the use is ahead, one step up when it is behind, and stays in the band", () => {
    // One day of seven is gone, so the pace is at 13.86 points. One reading gives no measure.
    const day = (used: number, units = 3): number => plan({ now: at(1), units, readings: [{ at: at(1), used, units }] }).count;
    expect(day(20)).toBe(2);
    expect(day(16.8)).toBe(3);
    expect(day(13)).toBe(3);
    expect(day(11)).toBe(3);
    expect(day(10)).toBe(4);
    expect(plan({ now: at(1), units: 3, readings: [{ at: at(1), used: 20, units: 3 }] }).lead).toBeCloseTo(20 - 97 / 7, 9);
  });

  it("stays in the limits of the rule", () => {
    const ahead = { now: at(1), readings: [{ at: at(1), used: 60, units: 1 }] };
    expect(plan({ ...ahead, units: 1 }).count).toBe(1);
    expect(plan({ ...ahead, units: 1, rule: { min: 0 } }).count).toBe(0);
    expect(plan({ now: at(3), units: 8 }).count).toBe(8);
    expect(plan({ rule: { start: 12 } }).count).toBe(8);
  });
});

describe("the pace rule with a measure", () => {
  // Two units for one day used 24 points: half a point for each unit in each hour.
  const readings: PaceReading[] = [{ at: at(0), used: 0, units: 0 }, { at: at(1), used: 24, units: 2 }];

  it("gives the largest count that lasts to the end of the window", () => {
    const result = plan({ now: at(1), readings, units: 2 });
    expect(result.perUnitHour).toBeCloseTo(0.5, 12);
    // The rest is 73 points for 144 hours, so one unit fits (72 points) and two units do not.
    expect(result).toMatchObject({ count: 1, basis: "measure" });
    expect(result.forecast).toBeCloseTo(96, 9);
    expect(plan({ now: at(4), readings: [...readings, { at: at(4), used: 24, units: 0 }], units: 1 }).count).toBe(2);
  });

  it("waits for the unit hours of the rule before the measure counts", () => {
    expect(plan({ now: at(1), readings, units: 2, rule: { measureHours: 48 } }).basis).toBe("measure");
    expect(plan({ now: at(1), readings, units: 2, rule: { measureHours: 49 } })).toMatchObject({ basis: "band", perUnitHour: null, count: 1 });
  });

  it("does not measure over a start of a new window, and reads no use from the window before", () => {
    const before = readings.map((reading) => ({ ...reading, at: reading.at - 3 * DAY }));
    const result = plan({ now: at(0), readings: before, units: 1 });
    expect(result).toMatchObject({ used: 0, basis: "measure", count: 1 });
    expect(result.perUnitHour).toBeCloseTo(0.5, 12);
    const next = plan({ now: at(1), readings: [...before, { at: at(1), used: 6, units: 1 }], units: 1 });
    expect(next.perUnitHour).toBeCloseTo(0.5, 12);
    expect(next.used).toBe(6);
  });

  it("gives the largest count when the units used no points", () => {
    const zero = plan({ now: at(1), readings: [{ at: at(0), used: 0, units: 0 }, { at: at(1), used: 0, units: 2 }], units: 2 });
    expect(zero).toMatchObject({ count: 8, basis: "measure", perUnitHour: 0, forecast: 0 });
  });

  it("starts no unit at the stop", () => {
    expect(plan({ now: at(5), readings: [...readings, { at: at(5), used: 97, units: 2 }], units: 2 })).toMatchObject({ count: 0, basis: "stop" });
    expect(plan({ now: at(5), readings: [{ at: at(5), used: 90, units: 2 }], units: 2, rule: { stopAt: 90 } }).basis).toBe("stop");
  });
});

describe("the problems of an input", () => {
  it("tells each bad value, and a plan refuses it", () => {
    const base: PaceInput = { window: WEEK, now: at(1), readings: [], units: 1 };
    const cases: [Partial<PaceInput>, string][] = [
      [{ now: at(7) }, "The time of the plan is not in the window."],
      [{ window: { start: 5, end: 5 } }, "The window needs a start before its end."],
      [{ units: -1 }, "The count of units needs a number that is not below 0."],
      [{ rule: { min: 5, max: 2 } }, "The param min of the pace rule is above max."],
      [{ rule: { speed: 1 } as never }, "The pace rule has no param speed."],
      [{ readings: [{ at: at(2), used: 1, units: 1 }] }, "The reading 0 is after the time of the plan."],
      [{ readings: [{ at: at(0), used: 101, units: 1 }] }, "The reading 0 needs a use from 0 to 100."],
      [{ readings: [{ at: at(0), used: 1, units: -1 }] }, "The reading 0 needs a count of units that is not below 0."],
      [{ readings: [{ at: at(0), used: 1, units: 1 }, { at: at(0), used: 2, units: 1 }] }, "The reading 1 is not after the reading before it."],
    ];
    expect(paceProblems(base)).toEqual([]);
    for (const [rest, problem] of cases) {
      expect(paceProblems({ ...base, ...rest })).toEqual([problem]);
      expect(() => pacePlan({ ...base, ...rest })).toThrow(problem);
    }
    expect(paceProblems({ ...base, rule: { stopAt: 101 } })[0]).toMatch(/^The param stopAt of the pace rule is not in its range/);
  });

  it("has a default in the range of each param", () => {
    for (const param of PACE_PARAMS) expect(paramProblem(param, param.default)).toBeUndefined();
  });
});

describe("the laws of the pace rule", () => {
  it("does not give a larger count when the last reading is higher", async () => {
    await fc.assert(
      fc.property(fc.double({ min: 0, max: 100, noNaN: true }), fc.double({ min: 0, max: 100, noNaN: true }), fc.integer({ min: 0, max: 8 }), fc.integer({ min: 1, max: 6 }), fc.boolean(), (a, b, units, days, measure) => {
        const count = (used: number): number =>
          plan({ now: at(days), units, readings: [...(measure ? [{ at: at(0), used: 0, units: 0 }] : []), { at: at(days), used, units }] }).count;
        expect(count(Math.max(a, b))).toBeLessThanOrEqual(count(Math.min(a, b)));
      }),
      { numRuns: 500, seed: seedOf("pace monotone") },
    );
  });

  it("spends a week with one plan each day, near the stop and not above 100 points", () => {
    let low = 0;
    for (let index = 0; index < 200; index += 1) {
      const r = random(seedOf("pace week")).fork(`week ${index}`);
      const rate = r.range(0.08, 0.5);
      const readings: PaceReading[] = [{ at: at(0), used: 0, units: 0 }];
      let units: number | null = null;
      let used = 0;
      for (let day = 0; day < 7; day += 1) {
        const next: number = plan({ now: at(day), readings, units }).count;
        units = next;
        used = Math.min(100, used + next * rate * 24 * r.range(0.9, 1.1));
        if (day < 6) readings.push({ at: at(day + 1), used, units: next });
      }
      expect(used, `the week ${index}`).toBeLessThan(100);
      if (used < 80) low += 1;
    }
    // A whole count cannot spend each rest, so a few weeks end with more points.
    expect(low).toBeLessThan(20);
  });
});

describe("the count in the engine", () => {
  it("is the capacity of a resource, so the tick holds it and no running job stops", () => {
    const job = (id: string): Job => ({ id, queue: "work", size: 1, needs: { sessions: 1 }, deps: [], priority: 1, affinity: null, since: 0 });
    const state = { ...emptyState({ queues: [{ id: "work", share: 1 }], spill: null }, [{ id: "sessions", capacity: 0 }]), waiting: ["a", "b", "c", "d"].map(job) };
    const first = plan({});
    const less = plan({ now: at(1), units: 2, readings: [{ at: at(1), used: 40, units: 2 }] });
    expect([first.count, less.count]).toEqual([2, 1]);
    const events: SchedulerEvent[] = [
      paceEvent(first, "sessions", at(0)),
      { type: "tick", at: at(0) },
      paceEvent(less, "sessions", at(1)),
      { type: "tick", at: at(1) },
      { type: "end", at: at(1) + 1, job: "a" },
      { type: "tick", at: at(1) + 1 },
      { type: "end", at: at(1) + 2, job: "b" },
      { type: "tick", at: at(1) + 2 },
    ];
    const run = replay(state, { kind: "fifo" }, events);
    expect(run.picks.map((pick) => pick.job)).toEqual(["a", "b", "c"]);
    expect(run.state.running.map((each) => each.job.id)).toEqual(["c"]);
  });
});
