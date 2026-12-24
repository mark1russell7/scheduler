/**
 * The speed bench: the time of one tick over seeded loads, for each policy of the registry, and the time of each replay.
 * It starts in CI only, because the load of a shared computer makes a local time useless.
 *
 * - `node tick.ts measure --base <folder> --out <file> [--job <index>] [--rungs <groups>] [--slow <factor>]`
 *   times the engine of this folder against the engine of the folder `--base`, and writes the records of the job.
 *   A group is a count of ready jobs, or `replay` for the replays. The default is each group.
 * - `node tick.ts read --records <folder> [--expect <outcome>]` reads the records of all jobs. It applies the limits
 *   of `tick-limits.json`, prints the limits that the jobs give, and fails when the gate does not pass.
 *   With `--expect block`, it fails when the gate does not block: the flip test of the gate.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gateLine, writeGateLine, type JobRecords } from "@mark1russell7/rigor-bench";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { createPrinter } from "@mark1russell7/text/print";
import { POLICIES } from "../src/index.ts";
import { REPLAYS } from "./replay-loads.ts";
import { REPLAY_RUNG, caseId, tickRead, type RungLimits } from "./tick-gate.ts";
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
    records: { type: "string" },
    expect: { type: "string", default: "pass" },
  },
});

if (positionals[0] === "measure") {
  if (values.base === undefined || values.out === undefined) throw new RangeError("The command measure needs --base and --out.");
  const groups = values.rungs === undefined ? [...RUNGS.map(String), REPLAY_RUNG] : values.rungs.split(",");
  const cases = groups.flatMap((group) => (group === REPLAY_RUNG ? REPLAYS.map((name) => caseId(REPLAY_RUNG, name)) : [...POLICIES.keys()].map((policy) => caseId(Number(group), policy))));
  const arm = (engine: string, slow: string): string[] => [process.execPath, join(here, "tick-arm.ts"), "--engine", resolve(engine), "--slow", slow];
  const job = Number(values.job);
  const run = await freshRun({
    base: { id: "base", command: arm(values.base, "1") },
    candidates: [{ id: "head", command: arm(join(here, ".."), values.slow) }],
    cases,
    rounds: ROUNDS,
    roundOffset: job * ROUNDS,
    job: values.job,
    order: "arms",
    timeoutMs: 120_000,
  });
  const records: JobRecords = { job: values.job, candidate: run.pairs["head"] ?? [], aa: run.pairs["base~aa"] ?? [], skipped: run.skipped };
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify({ env: run.env, ...records })}\n`);
  printer.line(`job ${values.job}: ${records.candidate.length} pairs of ${run.env.cpu}, ${run.skipped.length} cases skipped`);
} else if (positionals[0] === "read") {
  if (values.records === undefined) throw new RangeError("The command read needs --records.");
  const folder = values.records;
  const jobs = readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as JobRecords & { readonly env: { readonly cpu: string } });
  const file = JSON.parse(readFileSync(join(here, "tick-limits.json"), "utf8")) as { readonly rungs: Readonly<Record<string, { readonly limit: number }>> };
  const limits: RungLimits = Object.fromEntries(Object.entries(file.rungs).map(([rung, entry]) => [rung, entry.limit]));
  const read = tickRead(jobs, limits);
  printer.line(`jobs: ${jobs.map((job) => `${job.job} on ${job.env.cpu}`).join(", ")}`);
  printer.table(
    read.rungs.map((rung) => [rung.rung, rung.values.map((value) => value.toFixed(3)).join(" "), rung.derived?.limit ?? "-", rung.limit ?? "-", rung.cases.filter((item) => item.outcome !== "within").map((item) => `${item.case}=${item.outcome}`).join(" ") || "within"]),
    { head: ["ready jobs or replay", "worst ratio of each job", "limit of these jobs", "limit of the gate", "cases out of the limit"] },
  );
  writeGateLine(gateLine(read.rungs.flatMap((rung) => rung.cases), { title: "tick and replay speed gate", enforced: values.expect === "pass" }));
  printer.line(`outcome: ${read.outcome}, expected: ${values.expect}`);
  if (read.outcome !== values.expect) process.exitCode = 1;
} else {
  throw new RangeError("The command is measure or read.");
}
