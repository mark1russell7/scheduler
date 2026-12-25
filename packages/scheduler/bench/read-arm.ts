/**
 * One child process of the bench of the changed inputs: one way, one case, one line of JSON.
 *
 * `node read-arm.ts --way <shared or reference> --case <count of jobs>/<policy> [--runs <count>] [--samples <count>]`
 *
 * The line has the time of one read in milliseconds, and the field `answer`: the hash of the numbers of the read.
 * The gate compares the answers of the two ways, so a fast read with another answer is a block.
 */
import { parseArgs } from "node:util";
import { timeArm } from "@mark1russell7/rigor-bench";
import { canonicalJson, fnv1a32 } from "@mark1russell7/rigor-generators";
import { parseReadCase } from "./read-gate.ts";
import { READ_WAYS, readWork } from "./read-work.ts";
import { readLoad } from "./variant-loads.ts";

const { values } = parseArgs({ options: { way: { type: "string" }, case: { type: "string" }, runs: { type: "string", default: "1" }, samples: { type: "string", default: "3" } } });
const way = READ_WAYS.find((name) => name === values.way);
if (way === undefined || values.case === undefined) throw new RangeError("The arm needs --way with shared or reference, and --case.");

const { jobs, policy } = parseReadCase(values.case);
const samples = Number(values.samples);
const work = readWork(way, readLoad({ jobs, policy, runs: Number(values.runs) }));
let answer: number[] = [];
// One sample is a read of the full size. Its time is large, so it needs no warm-up.
const time = timeArm(() => (answer = work()), { samples, warmMs: samples === 1 ? 0 : 300, targetMs: 1 });
process.stdout.write(`${JSON.stringify({ ms: time.ms, answer: fnv1a32(canonicalJson(answer)).toString(16) })}\n`);
