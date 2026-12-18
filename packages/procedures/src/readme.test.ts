import { emptyState, type SchedulerState, type TickResult } from "@mark1russell7/scheduler";
import { Client, createRegistry, LocalTransport } from "@procedures/client";
import { expect, it } from "vitest";
import { schedulerModule } from "./index.ts";

// This test holds the example of the README. Change the README and this file together.
it("gives the pick of the example of the README", async () => {
  const tree = { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null };
  const job = { queue: "build", size: 1, needs: { workers: 1 }, deps: [], priority: 1, affinity: null, since: 0 };
  const state: SchedulerState = { ...emptyState(tree, [{ id: "workers", capacity: 1 }]), waiting: [{ ...job, id: "b1" }, { ...job, id: "b2" }] };
  const client = new Client({ transport: new LocalTransport({ registry: createRegistry(schedulerModule) }) });
  const result = await client.call<unknown, TickResult>({ service: "scheduler", operation: "tick" }, { state, policy: { kind: "multiqueue" }, now: 0 });
  expect(result.picks.map((pick) => pick.job)).toEqual(["b1"]);
});
