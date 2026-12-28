/**
 * The files that the mutation lane reads for a change.
 *
 * A pull request mutates only its changed files. But the gate of a package with `"gateOver": "package"` reads the sum
 * of all parts of the package, and its value comes from a run of all files. So a part with no changed file has no read,
 * and the score of the changed files alone is not the score that the gate compares. This program adds each source file
 * of such a package when one of them changed. The files of each other package stay as they are.
 *
 * The home of this rule is the command `list --runs --changed` of `@mark1russell7/rigor-mutation`. Delete this program
 * when that command gives each part of such a package.
 *
 * `node scripts/mutation-files.ts <file>` reads the changed paths from the file, one on each line, and prints the paths
 * that the lane reads.
 */
import { globSync, readFileSync } from "node:fs";

/** A group of files that the lane cuts into numbered parts, by the measured cost of their mutants. */
export interface LaneCut {
  readonly files: readonly string[];
  readonly count: number;
}

/** One package of the lane file, with the fields that this program reads. */
export interface LanePackage {
  readonly dir: string;
  readonly mutate?: readonly string[];
  readonly parts?: Readonly<Record<string, readonly string[]>>;
  readonly cuts?: Readonly<Record<string, LaneCut>>;
  readonly gateOver?: string;
}

/** The lane file `mutation.json`, with the fields that this program reads. */
export interface Lane {
  readonly packages: Readonly<Record<string, LanePackage>>;
}

/** This function gives the paths of a folder that match a glob. Each path starts at the folder. */
export type FindFiles = (dir: string, glob: string) => readonly string[];

/**
 * This function gives the source files of all parts and all groups of a package, from the folder of the lane file. As in
 * the lane, the globs with `!` of the package also apply to each part and each group.
 */
function partFiles(entry: LanePackage, find: FindFiles): string[] {
  const out = (entry.mutate ?? []).filter((glob) => glob.startsWith("!"));
  const groups = [...Object.values(entry.parts ?? {}), ...Object.values(entry.cuts ?? {}).map((cut) => cut.files)];
  const files = groups.flatMap((globs) => {
    const left = new Set([...globs, ...out].filter((glob) => glob.startsWith("!")).flatMap((glob) => find(entry.dir, glob.slice(1))));
    return globs.filter((glob) => !glob.startsWith("!")).flatMap((glob) => find(entry.dir, glob).filter((file) => !left.has(file)));
  });
  return files.map((file) => `${entry.dir}/${file}`);
}

/** This function gives the source file of a test file. It gives each other path with no change. */
function sourceOf(file: string): string {
  return file.replace(/\.(test|spec)\.(tsx?)$/, ".$2");
}

/**
 * This function gives the files that the lane reads for a change: the changed files, and each source file of a package
 * that one gate reads whole. A changed test file selects its source file, as in the lane.
 *
 * @param lane - The lane file.
 * @param changed - The changed paths, from the folder of the lane file.
 * @param find - The function that gives the files of a glob.
 */
export function mutationFiles(lane: Lane, changed: readonly string[], find: FindFiles): string[] {
  const sources = new Set(changed.map(sourceOf));
  const whole = Object.values(lane.packages)
    .filter((entry) => entry.gateOver === "package")
    .map((entry) => partFiles(entry, find))
    .filter((files) => files.some((file) => sources.has(file)));
  return [...new Set([...changed, ...whole.flat()])];
}

if (import.meta.main) {
  const [list] = process.argv.slice(2);
  if (list === undefined) throw new RangeError("Give the file with the changed paths.");
  const lane = JSON.parse(readFileSync("mutation.json", "utf8")) as Lane;
  const changed = readFileSync(list, "utf8").split("\n").filter((line) => line !== "");
  const find: FindFiles = (dir, glob) => globSync(glob, { cwd: dir }).map((file) => file.replaceAll("\\", "/")).sort();
  // The job of the workflow reads this list, and it has no installed packages. So the program writes the lines itself.
  process.stdout.write(mutationFiles(lane, changed, find).map((file) => `${file}\n`).join(""));
}
