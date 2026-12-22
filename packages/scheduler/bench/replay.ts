/**
 * The determinism gate of the engine: each case runs in fresh processes, and each process must give the same result.
 *
 * `node replay.ts [--drift] [--expect <outcome>]`
 *
 * It uses `freshArms` of `@mark1russell7/rigor-bench`. The gate reads no time, so the load of the computer does not change it.
 * With `--drift --expect block`, it fails when the gate does not block: the flip test of the gate.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gateLine, writeGateLine } from "@mark1russell7/rigor-bench";
import { freshArms } from "@mark1russell7/rigor-bench/fresh";
import { createPrinter } from "@mark1russell7/text/print";
import { REPLAY_CASES, recordedHash, replayRead } from "./replay-gate.ts";

/** The count of the processes of each case. */
const RUNS = 2;

const printer = createPrinter({ out: process.stdout, err: process.stderr });
const { values } = parseArgs({ options: { drift: { type: "boolean", default: false }, expect: { type: "string", default: "pass" } } });
const child = join(dirname(fileURLToPath(import.meta.url)), "replay-arm.ts");
const run = await freshArms({
  // Each process of a case has its own argv, so the gate reads a different result and does not stop at an error.
  arms: REPLAY_CASES.flatMap((name) =>
    Array.from({ length: RUNS }, (_, index) => ({ id: `${name} ${index}`, case: name, command: [process.execPath, child, "--run", String(index), ...(values.drift ? ["--drift"] : [])] })),
  ),
  rounds: 1,
  timeoutMs: 120_000,
});
const read = replayRead(
  run.processes.map((record) => {
    const hash = record.fields?.extra?.["result"];
    return typeof hash === "string" ? { case: record.case, hash } : { case: record.case };
  }),
  recordedHash(),
);
writeGateLine(gateLine(read.cases, { title: "determinism gate", enforced: values.expect === "pass" }));
printer.line(`outcome: ${read.outcome}, expected: ${values.expect}`);
if (read.outcome !== values.expect) process.exitCode = 1;
