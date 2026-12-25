/**
 * The bench of the changed inputs. A read gives the value volume of a plan with 445 jobs, and its volume without the edges of each of 12 jobs.
 * It starts in CI only, because the load of a shared computer makes a local time useless.
 *
 * - `node read.ts measure --out <file> [--way reference] [--parts gain,growth,full] [--sizes <counts>] [--rounds <count>]` times the shared read in fresh processes.
 *   - The part `gain` has pairs of the reference of the release 0.2.1 and the shared read, with 1 run for each input.
 *   - The part `growth` has the shared read at 100, 1000 and 10000 jobs.
 *   - The part `full` has one read of each way at the full size, with 30 runs. It is a record, and no gate reads it.
 *   With `--way reference`, the reference takes the place of the shared read: the flip test of the gates.
 * - `node read.ts read --records <file> [--gate gain|growth] [--expect <outcome>]` reads the gates.
 *   With `--expect block`, it fails when a gate does not block.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { caseRatios, gateLine, writeGateLine } from "@mark1russell7/rigor-bench";
import { armTimes, freshArms, freshRun, type ArmProcess } from "@mark1russell7/rigor-bench/fresh";
import { createPrinter } from "@mark1russell7/text/print";
import { GAIN_LIMIT, GAIN_POLICIES, GROWTH_LAW, GROWTH_POLICIES, GROWTH_SIZES, gainRead, growthRead, readCase, type ReadRecords } from "./read-gate.ts";
import { READ_WAYS, type ReadWay } from "./read-work.ts";
import { READ_JOBS, READ_RUNS } from "./variant-loads.ts";

/** The rounds of the gain and of the growth law. Three arms balance the order in each 6 rounds, and 6 growths give an interval of 95 %. */
const ROUNDS = 6;

/** The records of a job: the records of the gates, the computer and the reads of the full size. */
interface ReadFile extends ReadRecords {
  readonly cpu: string;
  readonly full: readonly ArmProcess[];
}

const here = dirname(fileURLToPath(import.meta.url));
const printer = createPrinter({ out: process.stdout, err: process.stderr });
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    way: { type: "string", default: "shared" },
    parts: { type: "string", default: "gain,growth,full" },
    sizes: { type: "string", default: GROWTH_SIZES.join(",") },
    rounds: { type: "string", default: String(ROUNDS) },
    records: { type: "string" },
    gate: { type: "string" },
    expect: { type: "string", default: "pass" },
  },
});
const child = (way: ReadWay, ...args: string[]): string[] => [process.execPath, join(here, "read-arm.ts"), "--way", way, ...args];
// The reference takes many seconds at the largest count of jobs. One sample with no warm-up is sufficient there.
const samples = (way: ReadWay, jobs: number): string[] => (way === "reference" && jobs >= 10_000 ? ["--samples", "1"] : []);

if (positionals[0] === "measure") {
  const way = READ_WAYS.find((name) => name === values.way);
  if (values.out === undefined || way === undefined) throw new RangeError("The command measure needs --out, and --way is shared or reference.");
  const parts = new Set(values.parts.split(","));
  const timeoutMs = 300_000;
  const rounds = Number(values.rounds);
  const gain = parts.has("gain")
    ? await freshRun({
        base: { id: "reference", command: child("reference") },
        candidates: [{ id: "head", command: child(way) }],
        cases: GAIN_POLICIES.map((policy) => readCase(READ_JOBS, policy)),
        rounds,
        order: "arms",
        timeoutMs,
      })
    : undefined;
  const sizes = values.sizes.split(",").map(Number);
  const growth = parts.has("growth")
    ? await freshArms({ arms: GROWTH_POLICIES.flatMap((policy) => sizes.map((jobs) => ({ id: readCase(jobs, policy), case: readCase(jobs, policy), command: child(way, ...samples(way, jobs)) }))), rounds, timeoutMs })
    : undefined;
  const full = parts.has("full")
    ? await freshArms({ arms: READ_WAYS.map((name) => ({ id: name, case: readCase(READ_JOBS, "strict-priority"), command: child(name, "--runs", String(READ_RUNS), "--samples", "1") })), rounds: 2, timeoutMs })
    : undefined;
  const file: ReadFile = {
    cpu: (gain ?? growth ?? full)?.env.cpu ?? "",
    gain: gain?.pairs["head"] ?? [],
    aa: gain?.pairs["reference~aa"] ?? [],
    growth: growth?.processes.map((record) => ({ case: record.case, round: record.round, ms: record.ms })) ?? [],
    full: full?.processes ?? [],
  };
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify(file)}\n`);
  printer.line(`${file.gain.length} pairs, ${file.growth.length} times of the growth law and ${file.full.length} reads of the full size on ${file.cpu}`);
} else if (positionals[0] === "read") {
  if (values.records === undefined) throw new RangeError("The command read needs --records.");
  const file = JSON.parse(readFileSync(values.records, "utf8")) as ReadFile;
  printer.line(`computer: ${file.cpu}`);
  if (file.gain.length > 0) printer.table(caseRatios(file.gain).map((item) => [item.case, item.ratio.toFixed(4), GAIN_LIMIT]), { head: ["jobs and policy", "shared over reference", "limit"] });
  const times = (records: readonly ArmProcess[]): (string | number)[][] => armTimes(records).map((item) => [item.arm, item.median.toFixed(1)]);
  if (file.growth.length > 0) printer.table(times(file.growth.map((record) => ({ ...record, arm: record.case, position: 0 }))), { head: ["jobs and policy", `time of a read in ms, ${GROWTH_LAW.map((span) => `${span.from} to ${span.to}: at most ${span.most} times`).join(", ")}`] });
  if (file.full.length > 0) printer.table(times(file.full), { head: [`${READ_JOBS} jobs, ${READ_RUNS} runs`, "time of a read in ms"] });
  const gates = [
    { name: "gain", read: gainRead(file) },
    { name: "growth", read: growthRead(file.growth) },
  ].filter((gate) => values.gate === undefined || gate.name === values.gate);
  if (gates.length === 0) throw new RangeError("The gate is gain or growth.");
  for (const { name, read } of gates) {
    writeGateLine(gateLine(read.cases, { title: `changed inputs: ${name} gate`, enforced: values.expect === "pass" }));
    printer.line(`${name}: ${read.outcome}, expected: ${values.expect}${read.cases.map((item) => (item.outcome === "within" ? "" : `\n  ${item.case}: ${item.outcome}`)).join("")}`);
    if (read.outcome !== values.expect) process.exitCode = 1;
  }
} else {
  throw new RangeError("The command is measure or read.");
}
