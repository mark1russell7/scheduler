/** The tests of the files that the mutation lane reads for a change. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  },
};
const WHOLE = ["packages/one/src/a.ts", "packages/one/src/b.ts", "packages/one/src/c.ts"];

test("a changed file of a package with one gate over its parts gives each file of each part", () => {
  for (const file of WHOLE) assert.deepEqual(mutationFiles(lane, [file], find).sort(), WHOLE);
});

test("a changed test file counts as its source file", () => {
  assert.deepEqual(mutationFiles(lane, ["packages/one/src/b.test.ts"], find).sort(), [...WHOLE, "packages/one/src/b.test.ts"].sort());
});

test("a package with a gate for each part, a package with no parts and a file in no part stay as they are", () => {
  const changed = ["packages/two/src/a.ts", "packages/three/src/a.ts", "packages/one/README.md", "packages/one/src/c.gen.ts"];
  assert.deepEqual(mutationFiles(lane, changed, find), changed);
  assert.deepEqual(mutationFiles(lane, [], find), []);
});

test("the plan of the lane of this repository has each part that the gate needs", () => {
  const folder = mkdtempSync(join(tmpdir(), "mutation-files-"));
  try {
    const own = JSON.parse(readFileSync("mutation.json", "utf8")) as Lane;
    const whole = Object.entries(own.packages).filter(([, entry]) => entry.gateOver === "package");
    assert.notEqual(whole.length, 0);
    for (const [name, entry] of whole) {
      const parts = Object.keys(entry.parts ?? {}).map((part) => `${name}.${part}`);
      for (const globs of Object.values(entry.parts ?? {})) {
        const list = join(folder, "changed.txt");
        writeFileSync(list, `${entry.dir}/${globs[0] ?? ""}\n`);
        writeFileSync(list, execFileSync(process.execPath, ["scripts/mutation-files.ts", list], { encoding: "utf8" }));
        const plan = execFileSync(process.execPath, ["node_modules/@mark1russell7/rigor-mutation/build/cli.js", "list", "--runs", "--changed", list], { encoding: "utf8" });
        assert.deepEqual(plan.trim().split("\n").sort(), [...parts].sort());
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
