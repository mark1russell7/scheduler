import { seedOf } from "@mark1russell7/rigor-generators";
import { checkConfig, checkSpace, configId } from "@mark1russell7/strategy-space";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { TOPOLOGY_AXES, TOPOLOGY_AXIS_NAMES, TOPOLOGY_PRESETS, TOPOLOGY_SPACE, TOPOLOGY_SPACE_NAME, topologyConfig, topologyOf, topologyPreset, topologyProblems, type TopologyPoint } from "./index.ts";

/** The rules of the design, written again with no strategy space: the test compares them with the constraints of the space. */
function designAllows(point: TopologyPoint): boolean {
  if (point.sessionKey === "item" && !(point.sessionLife === "item" && point.workerKind === "headless")) return false;
  if (point.sessionLife === "item" && point.workerKind === "none") return false;
  if ((point.contextPolicy === "fresh" || point.contextPolicy === "fork") && point.workerKind === "none") return false;
  if (point.workerKind === "none" && !["continue", "clear", "resume"].includes(point.contextPolicy)) return false;
  if (point.contextPolicy === "clear" && point.wipPerSession !== 1) return false;
  if (point.sessionsPerKey === "by-open-work" && !(point.sessionKey === "repository" || point.sessionKey === "initiative")) return false;
  return true;
}

/** This function gives each point of the axes, with no constraint. */
function allPoints(): TopologyPoint[] {
  let points: Record<string, unknown>[] = [{}];
  for (const axis of TOPOLOGY_AXIS_NAMES) {
    points = points.flatMap((partial) => TOPOLOGY_AXES[axis].map((value) => ({ ...partial, [axis]: axis === "wipPerSession" ? Number(value) : value })));
  }
  return points as unknown as TopologyPoint[];
}

const pointArb: fc.Arbitrary<TopologyPoint> = fc.record(
  Object.fromEntries(TOPOLOGY_AXIS_NAMES.map((axis) => [axis, axis === "wipPerSession" ? fc.constantFrom(1, 2, 3) : fc.constantFrom(...TOPOLOGY_AXES[axis])])),
) as unknown as fc.Arbitrary<TopologyPoint>;

describe("the topology policy space", () => {
  it("is a good space with one stage for each axis and one option for each value", () => {
    expect(checkSpace(TOPOLOGY_SPACE)).toEqual([]);
    expect(TOPOLOGY_SPACE.engine).toBe(TOPOLOGY_SPACE_NAME);
    expect(TOPOLOGY_SPACE.stages.map((stage) => stage.name)).toEqual(TOPOLOGY_AXIS_NAMES);
    for (const stage of TOPOLOGY_SPACE.stages) expect(stage.options.map((option) => option.id)).toEqual(TOPOLOGY_AXES[stage.name as keyof typeof TOPOLOGY_AXES]);
    expect(TOPOLOGY_AXES.contextPolicy).toEqual(["continue", "clear", "fork", "resume", "fresh"]);
    expect(TOPOLOGY_AXES.workerKind).toEqual(["none", "subagent", "headless"]);
  });

  it("has the nine presets as named configs, each a good point with its own config id", () => {
    expect(TOPOLOGY_PRESETS.map((preset) => preset.id)).toEqual(["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9"]);
    const ids = new Set<string>();
    for (const preset of TOPOLOGY_PRESETS) {
      expect(topologyProblems(preset.point), preset.id).toEqual([]);
      expect(TOPOLOGY_SPACE.named?.[preset.id]).toEqual(topologyConfig(preset.point));
      expect(topologyOf(topologyConfig(preset.point))).toEqual(preset.point);
      expect(topologyPreset(preset.id)).toBe(preset);
      ids.add(configId(TOPOLOGY_SPACE, topologyConfig(preset.point)));
    }
    expect(ids.size).toBe(TOPOLOGY_PRESETS.length);
    expect(topologyPreset("T10")).toBeUndefined();
  });

  it("gives T5 as T4 with worker classes, and T7 as a clear with one item in progress", () => {
    const point = (id: string): TopologyPoint | undefined => topologyPreset(id)?.point;
    expect({ ...point("T5"), classes: "one" }).toEqual(point("T4"));
    expect(point("T7")).toMatchObject({ contextPolicy: "clear", wipPerSession: 1, workerKind: "none" });
  });

  it("keeps a point exactly when the rules of the design keep it, over each point of the axes", () => {
    const points = allPoints();
    expect(points).toHaveLength(4 * 2 * 2 * 5 * 3 * 3 * 2 * 3);
    let kept = 0;
    for (const each of points) {
      const good = topologyProblems(each).length === 0;
      expect(good, JSON.stringify(each)).toBe(designAllows(each));
      expect(checkConfig(TOPOLOGY_SPACE, topologyConfig(each)).length === 0).toBe(good);
      if (good) kept += 1;
    }
    expect(kept).toBeGreaterThan(TOPOLOGY_PRESETS.length);
  });

  it("gives back the point of each good config", async () => {
    await fc.assert(
      fc.property(pointArb, (each) => {
        if (!designAllows(each)) {
          expect(() => topologyOf(topologyConfig(each))).toThrow(RangeError);
          return;
        }
        expect(topologyOf(topologyConfig(each))).toEqual(each);
      }),
      { numRuns: 300, seed: seedOf("topology config round trip") },
    );
  });

  it("gives a problem for a value out of its set, a missing axis and an unknown axis", () => {
    const good = topologyPreset("T3")?.point as TopologyPoint;
    expect(topologyProblems(null)).toHaveLength(1);
    expect(topologyProblems({ ...good, contextPolicy: "rewind" })).toEqual(["The axis contextPolicy needs one of continue, clear, fork, resume, fresh."]);
    expect(topologyProblems({ ...good, wipPerSession: "3" })).toEqual(["The axis wipPerSession needs one of 1, 2, 3."]);
    const { pick: _pick, ...missing } = good;
    expect(topologyProblems(missing)).toEqual(["The axis pick needs one of key-queue, multiqueue, multiqueue-warm."]);
    expect(topologyProblems({ ...good, speed: 2 })).toEqual(["A topology point has no axis speed."]);
    expect(topologyProblems({ ...good, contextPolicy: "fresh" })).not.toEqual([]);
  });
});
