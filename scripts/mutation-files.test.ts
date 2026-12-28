/** The tests of the files that the mutation lane reads for a change. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mutationFiles, type FindFiles, type Lane } from "./mutation-files.ts";

const DISK = ["src/a.ts", "src/b.ts", "src/c.ts", "src/c.gen.ts"];
const find: FindFiles = (_dir, glob) => (glob.includes("*") ? DISK.filter((file) => file.startsWith(glob.split("*")[0] ?? "") && file.endsWith(glob.split("*")[1] ?? "")) : DISK.filter((file) => file === glob));
const lane: Lane = {
  packages: {
    whole: { dir: "packages/one", gateOver: "package", parts: { left: ["src/a.ts"], right: ["src/b.ts", "src/c*.ts", "!src/c.gen.ts"] } },
    apart: { dir: "packages/two", parts: { left: ["src/a.ts"], right: ["src/b.ts"] } },
    plain: { dir: "packages/three" },
    cut: { dir: "packages/four", gateOver: "package", mutate: ["src/*.ts", "!src/c.gen.ts"], cuts: { all: { files: ["src/*.ts"], count: 2 } } },
  },
};
const WHOLE = ["packages/one/src/a.ts", "packages/one/src/b.ts", "packages/one/src/c.ts"];

test("a changed file of a package with one gate over its parts gives each file of each part", () => {
  for (const file of WHOLE) assert.deepEqual(mutationFiles(lane, [file], find).sort(), WHOLE);
});

test("a changed file of a package that the lane cuts by cost gives each file of the package that the lane mutates", () => {
  const files = WHOLE.map((file) => file.replace("one", "four"));
  for (const file of files) assert.deepEqual(mutationFiles(lane, [file], find).sort(), files);
  assert.deepEqual(mutationFiles(lane, ["packages/four/src/c.gen.ts"], find), ["packages/four/src/c.gen.ts"]);
});

test("a changed test file counts as its source file", () => {
  assert.deepEqual(mutationFiles(lane, ["packages/one/src/b.test.ts"], find).sort(), [...WHOLE, "packages/one/src/b.test.ts"].sort());
});

test("a package with a gate for each part, a package with no parts and a file in no part stay as they are", () => {
  const changed = ["packages/two/src/a.ts", "packages/three/src/a.ts", "packages/one/README.md", "packages/one/src/c.gen.ts"];
  assert.deepEqual(mutationFiles(lane, changed, find), changed);
  assert.deepEqual(mutationFiles(lane, [], find), []);
});

/** This function starts a command of the mutation lane and gives its text. The text of a failure is in the error. */
function laneCli(...args: readonly string[]): string {
  return execFileSync(process.execPath, ["node_modules/@mark1russell7/rigor-mutation/build/cli.js", ...args], { encoding: "utf8" });
}

test("the plan of the lane of this repository has each part that the gate needs, for a change of each file", () => {
  const folder = mkdtempSync(join(tmpdir(), "mutation-files-"));
  try {
    const own = JSON.parse(readFileSync("mutation.json", "utf8")) as Lane;
    const whole = Object.entries(own.packages).filter(([, entry]) => entry.gateOver === "package");
    assert.notEqual(whole.length, 0);
    const runs = laneCli("list", "--runs").trim().split("\n");
    for (const [name, entry] of whole) {
      const parts = runs.filter((run) => run.startsWith(`${name}.`)).sort();
      assert.ok(parts.length > 1, `The package ${name} has ${parts.length} parts.`);
      const globs = [...Object.values(entry.parts ?? {}), ...Object.values(entry.cuts ?? {}).map((cut) => cut.files)].flat();
      const files = globs.flatMap((glob) => globSync(glob, { cwd: entry.dir })).map((file) => file.replaceAll("\\", "/"));
      const plans = new Set<string>();
      for (const file of files.filter((path) => !path.endsWith(".test.ts"))) {
        const list = join(folder, "changed.txt");
        writeFileSync(list, `${entry.dir}/${file}\n`);
        const read = execFileSync(process.execPath, ["scripts/mutation-files.ts", list], { encoding: "utf8" });
        // A file that the lane does not mutate for this package stays alone. Each other file gives one and the same list.
        if (read.trim().split("\n").length === 1) continue;
        plans.add(read.trim().split("\n").sort().join("\n"));
      }
      assert.equal(plans.size, 1);
      const list = join(folder, "changed.txt");
      writeFileSync(list, [...plans].join("\n"));
      assert.deepEqual(laneCli("list", "--runs", "--changed", list).trim().split("\n").sort(), parts);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the measured cost of the mutants puts each numbered part of the lane under its target of time", () => {
  assert.match(laneCli("cost-check"), /each of \d+ parts is in its target/);
});
