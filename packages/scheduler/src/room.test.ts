import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Job } from "./model.ts";
import { rootOf, roomOf, startFacts, startReader, type Room } from "./room.ts";

const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, queue: "q", size: 1, needs: { mem: 2 }, deps: [], priority: 1, affinity: null, since: 0, ...extra });

/** This function gives a room that counts each read of its running jobs. */
function counted(running: readonly Job[]): { readonly room: Room; readonly reads: () => number } {
  let reads = 0;
  const base = roomOf({ mem: 16 }, running);
  const room: Room = {
    ...base,
    get running() {
      reads += 1;
      return running;
    },
  };
  return { room, reads: () => reads };
}

describe("the top job of a job that starts", () => {
  const running = [job("top"), job("mid", { parent: "top" }), job("other")];

  it("is the job itself with no parent, and the call does not read the running jobs", () => {
    const { room, reads } = counted(running);
    expect(rootOf(room, job("new"))).toBe("new");
    expect(startFacts(room, job("new"))).toEqual({ root: "new", draw: { mem: 2 }, claim: { mem: 2 }, short: [], over: [], safe: true });
    // A tick asks this for each waiting job at each pick, so one map for each job is most of the cost of a long queue.
    expect(reads()).toBe(0);
  });

  it("is the first ancestor whose parent does not run", () => {
    const { room } = counted(running);
    expect(rootOf(room, job("new", { parent: "mid" }))).toBe("top");
    expect(rootOf(room, job("new", { parent: "other" }))).toBe("other");
    expect(rootOf(room, job("new", { parent: "gone" }))).toBe("new");
  });
});

describe("the safe order after a start", () => {
  // The tree a holds 2 and claims 6 of 8 units.
  const room = (): Room => roomOf({ mem: 8, disk: 1 }, [job("a", { claim: { mem: 6 } })]);

  it("does not hold a start whose claim is its need", () => {
    expect(startFacts(room(), job("b", { claim: { mem: 2 } })).safe).toBe(true);
  });

  it("holds a start whose claim is above its need on a resource, also one that its needs do not name", () => {
    expect(startFacts(room(), job("b", { needs: { mem: 3 }, claim: { mem: 8 } })).safe).toBe(false);
    expect(startFacts(room(), job("b", { claim: { disk: 2 } })).safe).toBe(false);
  });
});

describe("the reader of the starts of one tick", () => {
  const amounts = fc.record({ mem: fc.integer({ min: -1, max: 6 }), disk: fc.integer({ min: 0, max: 3 }) }, { requiredKeys: [] }) as fc.Arbitrary<Record<string, number>>;
  const shape = fc.record({ needs: amounts, claim: fc.option(amounts, { nil: undefined }), parent: fc.option(fc.nat(5), { nil: undefined }) });
  const jobsOf = (prefix: string, shapes: readonly { needs: Record<string, number>; claim: Record<string, number> | undefined; parent: number | undefined }[]): Job[] =>
    shapes.map(({ needs, claim, parent }, k) => job(`${prefix}${k}`, { needs, ...(claim === undefined ? {} : { claim }), ...(parent === undefined ? {} : { parent: `run${parent}` }) }));

  it("gives the facts of `startFacts` for each job, in each room of a tick", async () => {
    await fc.assert(
      fc.property(fc.array(shape, { maxLength: 5 }), fc.array(shape, { minLength: 1, maxLength: 12 }), (runs, waits) => {
        const running = jobsOf("run", runs);
        const waiting = [...jobsOf("wait", waits), ...running];
        const read = startReader();
        // One tick has many rooms, because each pick changes the running jobs.
        for (const some of [running, running.slice(1), []]) {
          const room = roomOf({ mem: 8, disk: 2 }, some);
          const facts = read(room);
          for (const each of waiting) {
            const { top, facts: got } = facts(each);
            const expected = startFacts(room, each);
            expect(top ? { ...got, root: each.id } : got).toEqual(expected);
            expect(top).toBe(expected.root === each.id);
          }
        }
      }),
    );
  });

  it("calculates the facts one time for the jobs with the same needs and the same claim", () => {
    const { room, reads } = counted([job("top")]);
    const facts = startReader()(room);
    const first = facts(job("a")).facts;
    expect(facts(job("b")).facts).toBe(first);
    expect(facts(job("c", { needs: { mem: 2, disk: 0 } })).facts).toBe(first);
    expect(facts(job("d", { needs: { mem: 3 } })).facts).not.toBe(first);
    expect(facts(job("e", { claim: { mem: 4 } })).facts).not.toBe(first);
    expect(reads()).toBe(0);
  });
});
