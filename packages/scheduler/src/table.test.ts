import { describe, expect, it } from "vitest";
import { FORWARD_CASES, forwardCase } from "../test/forward-inputs.ts";
import { LEASES, PLAN, type TableInput } from "../test/recorded-inputs.ts";
import { POLICIES, forwardRun, hybridPolicy, policyRegistry, policyTable, policyTerm, type ForwardInput, type Job, type PolicyDefinition, type PolicyRegistry, type PolicyRow, type PolicySpec } from "./index.ts";

/** This function gives the hybrids of the recorded table, by their kinds. Each one is a term over the policies of the package. */
const hybrids = (): PolicyDefinition[] => [
  hybridPolicy("multiqueue, then shortest-job", { combinator: "sequence", args: [policyTerm({ kind: "multiqueue" }), policyTerm({ kind: "shortest-job" })] }),
  hybridPolicy("multiqueue, then earliest-deadline", { combinator: "sequence", args: [policyTerm({ kind: "multiqueue" }), policyTerm({ kind: "earliest-deadline" })] }),
  hybridPolicy("vote of fifo, shortest-job and drf", {
    combinator: "portfolio",
    args: [policyTerm({ kind: "fifo" }), policyTerm({ kind: "shortest-job" }), policyTerm({ kind: "drf" })],
    spec: { pick: "vote" },
  }),
];

/**
 * This function gives the registry of the recorded table and all its policies. Each test calls it for itself.
 * A constant here makes the hybrids while the file loads, and then each mutant of the hybrids starts all tests.
 */
function tablePolicies(): { readonly registry: PolicyRegistry; readonly all: readonly PolicySpec[] } {
  const registry = policyRegistry([...POLICIES.values(), ...hybrids()]);
  return { registry, all: [...registry.keys()].map((kind) => ({ kind })) };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** This function gives the Markdown table of the rows, with the waits and the span in the unit `unitMs`. */
function markdown(rows: readonly PolicyRow[], unitMs: number, unit: string): string {
  const time = (ms: number | undefined): string => (ms === undefined ? "-" : (ms / unitMs).toFixed(1));
  const resources = Object.keys(rows[0]?.use ?? {});
  const head = ["Policy", "Started", "Not started", `Mean wait (${unit})`, `p50 (${unit})`, `p95 (${unit})`, `Longest (${unit})`, `Span (${unit})`, ...resources.map((id) => `Use of \`${id}\``)];
  const lines = rows.map((row) => [
    `\`${row.policy.kind}\``,
    row.started,
    row.unplanned,
    ...[row.waits?.mean, row.waits?.p50, row.waits?.p95, row.waits?.max, row.spanMs].map(time),
    ...resources.map((id) => `${((row.use[id] ?? 0) * 100).toFixed(1)}%`),
  ]);
  return [head, head.map((_, index) => (index === 0 ? "---" : "---:")), ...lines].map((cells) => `| ${cells.join(" | ")} |`).join("\n");
}

/** This function gives an input with one resource `slot` of the capacity 1, one queue and the horizon 10. */
function small(waiting: readonly Job[], more: Partial<ForwardInput> = {}): TableInput {
  return {
    state: { resources: [{ id: "slot", capacity: 1 }], tree: { queues: [{ id: "q", share: 1 }], spill: null }, waiting, running: [], ended: [], warm: [], seed: 0, ticks: 0 },
    start: 0,
    horizonMs: 10,
    ...more,
  };
}

/** This function gives a job of the queue `q` that needs one slot. */
function job(id: string, size: number, more: Partial<Job> = {}): Job {
  return { id, queue: "q", size, needs: { slot: 1 }, deps: [], priority: 0, affinity: null, since: 0, ...more };
}

describe("the replay table of the policies", () => {
  it("gives the recorded table of each policy on the recorded leases and on the recorded plan", async () => {
    const { registry, all } = tablePolicies();
    const text = `# The replay table of the policies

This file comes from \`packages/scheduler/src/table.test.ts\`. Do not edit it. After a change that is correct, write it again with \`vitest run src/table.test.ts -u\`.

Each row is one policy with its default params on the same jobs. \`policyTable\` gives the rows. The wait of a job that can start but gets no pick goes to the end of the horizon. The use of a resource is a mean over the span of the run.

## A recorded hour of memory leases

${LEASES.state.waiting.length} leases come at their recorded times, and ${LEASES.state.running.length} leases run at the start. The capacity is ${LEASES.state.resources[0]?.capacity} MB, and the horizon is ${LEASES.horizonMs / MINUTE} minutes. No lease has a deadline, so \`earliest-deadline\` gives the picks of \`fifo\`.

${markdown(policyTable(LEASES, all, registry), MINUTE, "min")}

## A recorded plan of a queue of work

${PLAN.state.waiting.length} jobs wait, and ${PLAN.state.running.length} jobs run at the start. There are ${PLAN.lanes?.lanes.length} worker lanes, and the horizon is ${PLAN.horizonMs / HOUR} hours. The jobs that do not start have a dependency that does not end in the plan. Each job needs one lane, so the backfill policies give the picks of \`fifo\`.

${markdown(policyTable(PLAN, all, registry), HOUR, "h")}
`;
    await expect(text).toMatchFileSnapshot("../../../docs/REPLAY-TABLE.md");
  });

  it("gives the waits, the span and the use of a small example", () => {
    // The order of fifo is a (0 to 4), b (4 to 6), c (6 to 12). The order of shortest-job is b (0 to 2), a (2 to 6), c (6 to 12).
    const input = small([job("a", 4), job("b", 2), job("c", 6)]);
    expect(policyTable(input, [{ kind: "fifo" }, { kind: "shortest-job" }])).toEqual([
      { policy: { kind: "fifo" }, started: 3, unplanned: 0, waits: { count: 3, mean: 10 / 3, p50: 4, p95: 5.8, max: 6 }, spanMs: 10, use: { slot: 1 } },
      { policy: { kind: "shortest-job" }, started: 3, unplanned: 0, waits: { count: 3, mean: 8 / 3, p50: 2, p95: 5.6, max: 6 }, spanMs: 10, use: { slot: 1 } },
    ]);
  });

  it("starts the wait of a job at the end of its last dependency or at its request", () => {
    // The job a runs from 0 to 3, and b can start only from then. The request of c comes at 5, and c starts at once.
    const input = small([job("a", 3), job("b", 1, { deps: ["a"] }), job("c", 1, { deps: ["request"] })], { outside: { request: 5 } });
    const [row] = policyTable(input, [{ kind: "fifo" }]);
    expect(row).toMatchObject({ started: 3, waits: { count: 3, max: 0 }, spanMs: 6 });
    expect(row?.use["slot"]).toBeCloseTo(5 / 6, 12);
  });

  it("counts the wait of a job with no pick to the horizon, and no wait for a job with an open dependency", () => {
    // The job a starts at 0 after a wait of 10. The job b waits from -5 to the horizon at 10. The other jobs cannot start.
    const input = small([job("a", 20, { since: -10 }), job("b", 1, { since: -5 }), job("late", 1, { deps: ["a"] }), job("gone", 1, { deps: ["unknown"] })]);
    expect(policyTable(input, [{ kind: "fifo" }])).toEqual([
      { policy: { kind: "fifo" }, started: 1, unplanned: 3, waits: { count: 2, mean: 12.5, p50: 12.5, p95: 14.75, max: 15 }, spanMs: 10, use: { slot: 1 } },
    ]);
  });

  it("gives no wait and no use for an input with no job", () => {
    expect(policyTable(small([]), [{ kind: "fifo" }])).toEqual([{ policy: { kind: "fifo" }, started: 0, unplanned: 0, waits: null, spanMs: 0, use: { slot: 0 } }]);
  });

  it("keeps the counts and the limits of each row on seeded inputs, and each row does not depend on the other rows", () => {
    const { registry, all } = tablePolicies();
    for (let index = 0; index < FORWARD_CASES; index += 6) {
      const { policy: _, ...input } = forwardCase(index);
      const rows = policyTable(input, all, registry);
      expect(policyTable(input, [...all].reverse(), registry).reverse()).toEqual(rows);
      for (const row of rows) {
        const run = forwardRun({ ...input, policy: row.policy }, registry);
        const label = `the policy ${row.policy.kind} on the input ${index}`;
        expect(row.started + row.unplanned, label).toBe(input.state.waiting.length);
        expect(row.waits?.count ?? 0, label).toBe(run.picks.length + run.unplanned.filter((each) => each.reason.kind === "horizon").length);
        expect(row.spanMs, label).toBeLessThanOrEqual(input.horizonMs);
        // The use is the time that the lanes are busy. The lanes of a run come from the picks, so this is a second count.
        const lanes = input.lanes?.lanes ?? [];
        const busy = lanes.reduce((sum, lane) => sum + run.picks.filter((pick) => pick.lane === lane.id).reduce((time, pick) => time + Math.min(pick.end, run.horizonEnd) - pick.start, 0), 0);
        expect((row.use["lanes"] ?? 0) * row.spanMs * lanes.length, label).toBeCloseTo(busy, 0);
        expect(row.use["lanes"], label).toBeLessThanOrEqual(1 + 1e-12);
      }
    }
  });

  it("separates the policies on the two recorded inputs", () => {
    const { registry, all } = tablePolicies();
    for (const input of [LEASES, PLAN]) {
      const rows = policyTable(input, all, registry);
      expect(new Set(rows.map((row) => JSON.stringify([row.started, row.waits, row.use]))).size).toBeGreaterThanOrEqual(6);
    }
  });

  it("holds the facts that the text of the recorded table tells", () => {
    expect([...LEASES.state.waiting, ...PLAN.state.waiting].filter((each) => each.deadline !== undefined)).toEqual([]);
    const { unplanned } = forwardRun({ ...PLAN, policy: { kind: "fifo" } });
    expect(new Set(unplanned.map((each) => each.reason.kind))).toEqual(new Set(["outside", "late"]));
  });

  it("refuses a policy that the registry does not have", () => {
    expect(() => policyTable(LEASES, [{ kind: "no-policy" }])).toThrow(RangeError);
  });
});
