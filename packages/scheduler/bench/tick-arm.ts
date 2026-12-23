/**
 * One child process of the tick bench: one build of the engine, one case, one line of JSON.
 *
 * `node tick-arm.ts --engine <folder of the package> --case <count>/<policy> [--slow <factor>]`
 *
 * The load is from this folder, and the engine is from the folder of `--engine`. Thus the two arms of a pair time
 * two builds on the same load. The factor `--slow` makes each sample wait, so a flip test reads a real slowdown.
 */
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { timeArm } from "@mark1russell7/rigor-bench";
import { fnv1a32 } from "@mark1russell7/rigor-generators";
import { parseCase } from "./tick-gate.ts";
import { LOAD_NOW, tickLoad } from "./tick-loads.ts";

const { values } = parseArgs({ options: { engine: { type: "string" }, case: { type: "string" }, slow: { type: "string", default: "1" } } });
if (values.engine === undefined || values.case === undefined) throw new RangeError("The arm needs --engine and --case.");

const { rung, policy } = parseCase(values.case);
const engine = (await import(pathToFileURL(join(resolve(values.engine), "src/index.ts")).href)) as typeof import("../src/index.ts");

if (!engine.POLICIES.has(policy)) {
  // A new policy of the branch is not in the engine of main, so this case has no pair.
  process.stdout.write(`${JSON.stringify({ skipped: `the engine has no policy ${policy}` })}\n`);
} else {
  const state = tickLoad(rung);
  let picks = "";
  const time = timeArm(
    () => {
      const result = engine.tick(state, { kind: policy }, LOAD_NOW);
      picks = result.picks.map((pick) => pick.job).join(" ");
      return result;
    },
    { samples: 7, warmMs: 200, targetMs: 20, slow: Number(values.slow) },
  );
  process.stdout.write(`${JSON.stringify({ ms: time.ms, hash: fnv1a32(picks).toString(16) })}\n`);
}
