/**
 * One child process of the determinism gate: one case and one line of JSON with the hash of its result.
 *
 * `node replay-arm.ts --run <index> --case <case> [--drift]`
 *
 * The flag `--drift` adds the id of the process to the result, so a flip test reads a result that changes.
 */
import { parseArgs } from "node:util";
import { replayHash } from "./replay-gate.ts";

const { values } = parseArgs({ options: { run: { type: "string" }, case: { type: "string" }, drift: { type: "boolean", default: false } } });
if (values.case === undefined) throw new RangeError("The arm needs --case.");

const start = performance.now();
const result = replayHash(values.case);
process.stdout.write(`${JSON.stringify({ ms: performance.now() - start, result: values.drift ? `${result}-${process.pid}` : result })}\n`);
