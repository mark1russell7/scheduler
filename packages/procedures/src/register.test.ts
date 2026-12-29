/** The test of the registration: the import of the package registers nothing, and the import of `register` registers each procedure. */
import { PROCEDURE_REGISTRY } from "@procedures/client";
import { expect, it } from "vitest";

const registered = (): string[] =>
  PROCEDURE_REGISTRY.getAll()
    .map((procedure) => procedure.path.join("."))
    .filter((path) => path.startsWith("scheduler."))
    .sort();

it("registers the procedures only with the import of register", async () => {
  await import("./index.ts");
  expect(registered()).toEqual([]);
  await import("./register.ts");
  expect(registered()).toEqual(["scheduler.affinity", "scheduler.compare", "scheduler.contextChoice", "scheduler.contextPlan", "scheduler.explain", "scheduler.forward", "scheduler.levelCheck", "scheduler.levelReorg", "scheduler.load", "scheduler.loadCompare", "scheduler.multiqueue", "scheduler.multiqueueReplay", "scheduler.pace", "scheduler.parents", "scheduler.picks", "scheduler.place", "scheduler.plan", "scheduler.planValue", "scheduler.pool", "scheduler.poolAccounts", "scheduler.prune", "scheduler.replay", "scheduler.scenarioPolicy", "scheduler.scenarioRun", "scheduler.scenarioScores", "scheduler.simulate", "scheduler.simulateCompare", "scheduler.simulateReplay", "scheduler.simulateSpeedups", "scheduler.sizeFit", "scheduler.slope", "scheduler.state", "scheduler.table", "scheduler.tick", "scheduler.topology", "scheduler.worth"]);
});
