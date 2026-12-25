/**
 * The speed bench: the time of one tick over seeded loads, for each policy of the registry, and the time of each replay.
 * It starts in CI only, because the load of a shared computer makes a local time useless.
 *
 * - `node tick.ts measure --base <folder> --out <file> [--job <index>] [--rungs <groups>] [--slow <factor>]`
 *   times the engine of this folder against the engine of the folder `--base`, and writes the records of the job.
 *   A group is a count of ready jobs, or `replay` for the replays. The default is each group.
 *   With `--again <cases>`, it times only these cases, with two times the rounds: the second read.
 * - `node tick.ts read --records <folder> [--expect <outcome>]` reads the records of all jobs. It applies the limits
 *   of `tick-limits.json`, prints the limits that the jobs give, and fails when the gate does not pass.
 *   With `--expect block`, it fails when the gate does not block: the flip test of the gate.
 *   With `--again-to <file>`, a no read that more rounds can decide does not fail. The program then adds the line
 *   `again=<cases>` to the file, for the second read. With `--second <folder>`, it reads the records of both reads.
 */
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gateLine, writeGateLine, type JobRecords } from "@mark1russell7/rigor-bench";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { createPrinter } from "@mark1russell7/text/print";
import { POLICIES } from "../src/index.ts";
import { REPLAYS } from "./replay-loads.ts";
import { REPLAY_RUNG, SECOND_READ_FACTOR, casesToReadAgain, caseId, tickRead, tickReadTwice, type RungLimits } from "./tick-gate.ts";
import { RUNGS } from "./tick-loads.ts";

/** The rounds of each job. Three arms balance the order in each 6 rounds. */
const ROUNDS = 6;

const here = dirname(fileURLToPath(import.meta.url));
const printer = createPrinter({ out: process.stdout, err: process.stderr });
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: "string" },
    out: { type: "string" },
    job: { type: "string", default: "0" },
    rungs: { type: "string" },
    slow: { type: "string", default: "1" },
    again: { type: "string" },
    records: { type: "string" },
    second: { type: "string" },
    "again-to": { type: "string" },
    expect: { type: "string", default: "pass" },
  },
});

/** The records of one job, with its computer. */
type JobFile = JobRecords & { readonly env: { readonly cpu: string } };

/** This function gives the records of each job of a folder. */
function jobFiles(folder: string): JobFile[] {
  return readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as JobFile);
}

if (positionals[0] === "measure") {
  if (values.base === undefined || values.out === undefined) throw new RangeError("The command measure needs --base and --out.");
  const groups = values.rungs === undefined ? [...RUNGS.map(String), REPLAY_RUNG] : values.rungs.split(",");
  const each = groups.flatMap((group) => (group === REPLAY_RUNG ? REPLAYS.map((name) => caseId(REPLAY_RUNG, name)) : [...POLICIES.keys()].map((policy) => caseId(Number(group), policy))));
  const again = values.again?.split(",");
  const cases = again === undefined ? each : each.filter((name) => again.includes(name));
  if (again !== undefined && cases.length !== again.length) throw new RangeError(`The bench does not have each case of ${values.again}.`);
  const rounds = again === undefined ? ROUNDS : ROUNDS * SECOND_READ_FACTOR;
  // The two reads have different labels, because one pool holds the records of both.
  const label = again === undefined ? values.job : `again-${values.job}`;
  const arm = (engine: string, slow: string): string[] => [process.execPath, join(here, "tick-arm.ts"), "--engine", resolve(engine), "--slow", slow];
  const job = Number(values.job);
  const run = await freshRun({
    base: { id: "base", command: arm(values.base, "1") },
    candidates: [{ id: "head", command: arm(join(here, ".."), values.slow) }],
    cases,
    rounds,
    roundOffset: job * rounds,
    job: label,
    order: "arms",
    timeoutMs: 120_000,
  });
  const records: JobRecords = { job: label, candidate: run.pairs["head"] ?? [], aa: run.pairs["base~aa"] ?? [], skipped: run.skipped };
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify({ env: run.env, ...records })}\n`);
  printer.line(`job ${label}: ${records.candidate.length} pairs of ${run.env.cpu}, ${run.skipped.length} cases skipped`);
} else if (positionals[0] === "read") {
  if (values.records === undefined) throw new RangeError("The command read needs --records.");
  const jobs = jobFiles(values.records);
  const second = values.second === undefined ? undefined : jobFiles(values.second);
  const file = JSON.parse(readFileSync(join(here, "tick-limits.json"), "utf8")) as { readonly rungs: Readonly<Record<string, { readonly limit: number }>> };
  const limits: RungLimits = Object.fromEntries(Object.entries(file.rungs).map(([rung, entry]) => [rung, entry.limit]));
  const read = second === undefined ? tickRead(jobs, limits) : tickReadTwice(jobs, second, limits);
  const again = values["again-to"] === undefined ? [] : casesToReadAgain(read);
  printer.line(`jobs: ${[...jobs, ...(second ?? [])].map((job) => `${job.job} on ${job.env.cpu}`).join(", ")}`);
  printer.table(
    read.rungs.map((rung) => [rung.rung, rung.values.map((value) => value.toFixed(3)).join(" "), rung.derived?.limit ?? "-", rung.limit ?? "-", rung.cases.filter((item) => item.outcome !== "within").map((item) => `${item.case}=${item.outcome}`).join(" ") || "within"]),
    { head: ["ready jobs or replay", "worst ratio of each job", "limit of these jobs", "limit of the gate", "cases out of the limit"] },
  );
  writeGateLine(gateLine(read.rungs.flatMap((rung) => rung.cases), { title: "tick and replay speed gate", enforced: values.expect === "pass" && again.length === 0 }));
  printer.line(`outcome: ${read.outcome}, expected: ${values.expect}`);
  if (values["again-to"] !== undefined) appendFileSync(values["again-to"], `again=${again.join(",")}\n`);
  if (again.length > 0) printer.line(`A second read with ${SECOND_READ_FACTOR} times the rounds decides these cases: ${again.join(", ")}.`);
  else if (read.outcome !== values.expect) process.exitCode = 1;
} else {
  throw new RangeError("The command is measure or read.");
}
