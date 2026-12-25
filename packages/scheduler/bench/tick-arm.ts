/**
 * One child process of the speed bench: one build of the engine, one case, one line of JSON.
 *
 * `node tick-arm.ts --engine <folder of the package> --case <case> [--slow <factor>]`
 *
 * A case is `<count>/<policy>` for a tick, or `replay/<replay>` for a replay.
 * The load is from this folder, and the engine is from the folder of `--engine`. Thus the two arms of a pair time
 * two builds on the same load. The factor `--slow` makes each sample wait, so a flip test reads a real slowdown.
 */
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { timeArm } from "@mark1russell7/rigor-bench";
import { fnv1a32 } from "@mark1russell7/rigor-generators";
import { replayWork } from "./replay-loads.ts";
import { REPLAY_RUNG, parseCase } from "./tick-gate.ts";
import { LOAD_NOW, tickLoad } from "./tick-loads.ts";

const { values } = parseArgs({ options: { engine: { type: "string" }, case: { type: "string" }, slow: { type: "string", default: "1" } } });
if (values.engine === undefined || values.case === undefined) throw new RangeError("The arm needs --engine and --case.");

const { rung, name } = parseCase(values.case);
const source = join(resolve(values.engine), "src");
const engine = (await import(pathToFileURL(join(source, "index.ts")).href)) as typeof import("../src/index.ts");
const sampling = { samples: 7, warmMs: 200, targetMs: 20, slow: Number(values.slow) };

if (rung === REPLAY_RUNG) {
  const flat = (await import(pathToFileURL(join(source, "multiqueue/index.ts")).href)) as typeof import("../src/multiqueue/index.ts");
  const { simulate } = (await import(pathToFileURL(join(source, "simulate/index.ts")).href)) as typeof import("../src/simulate/index.ts");
  const work = replayWork(name, { replay: engine.replay, multiqueueReplay: flat.multiqueueReplay, simulate });
  let picks: string[] = [];
  const time = timeArm(() => (picks = work()), sampling);
  process.stdout.write(`${JSON.stringify({ ms: time.ms, hash: fnv1a32(picks.join(" ")).toString(16) })}\n`);
} else if (!engine.POLICIES.has(name)) {
  // A new policy of the branch is not in the engine of main, so this case has no pair.
  process.stdout.write(`${JSON.stringify({ skipped: `the engine has no policy ${name}` })}\n`);
} else {
  const state = tickLoad(Number(rung));
  let picks = "";
  const time = timeArm(
    () => {
      const result = engine.tick(state, { kind: name }, LOAD_NOW);
      picks = result.picks.map((pick) => pick.job).join(" ");
      return result;
    },
    sampling,
  );
  process.stdout.write(`${JSON.stringify({ ms: time.ms, hash: fnv1a32(picks).toString(16) })}\n`);
}
