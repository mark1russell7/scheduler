/**
 * The golden record of the simulator: the hash of the whole result of the release 0.2.1 for each seeded input of `simulation-inputs.ts`.
 * A hash that changes is a change of an answer, so do not make the record again from this package.
 *
 * `node test/simulation-golden.ts --engine <folder of the package>` writes the record of another version of the engine.
 */
import { readFileSync, writeFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { canonicalHash } from "@mark1russell7/rigor-generators";
import type { Simulation, SimulationInput } from "../src/simulate/index.ts";
import { simulationInput } from "./simulation-inputs.ts";

/** The content of the file of the record. */
export interface SimulationGolden {
  readonly schema: "simulation-golden/1";
  /** The version of the engine that gave the results. */
  readonly engine: string;
  /** The hash of the result of each seed, from the seed 0. */
  readonly results: readonly string[];
}

/** The count of the inputs of the record. */
const COUNT = 200;

const FILE = new URL("./simulation-golden.json", import.meta.url);

/** This function reads the record from its file. */
export function simulationGolden(): SimulationGolden {
  return JSON.parse(readFileSync(FILE, "utf8")) as SimulationGolden;
}

/** This function gives the hash of the result of a seed. The result has the record of each run. */
export function resultHash(simulate: (input: SimulationInput) => Simulation, seed: number): string {
  return canonicalHash(simulate({ ...simulationInput(seed), keepRuns: true }));
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { values } = parseArgs({ options: { engine: { type: "string" } } });
  if (values.engine === undefined) throw new RangeError("The script needs --engine.");
  const folder = resolve(values.engine);
  const { simulate } = (await import(pathToFileURL(join(folder, "src/simulate/index.ts")).href)) as typeof import("../src/simulate/index.ts");
  const { version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { readonly version: string };
  const record: SimulationGolden = { schema: "simulation-golden/1", engine: version, results: Array.from({ length: COUNT }, (_, seed) => resultHash(simulate, seed)) };
  writeFileSync(FILE, `${JSON.stringify(record, null, 2)}\n`);
}
