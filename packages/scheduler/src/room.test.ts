import { describe, expect, it } from "vitest";
import type { Job } from "./model.ts";
import { rootOf, roomOf, startFacts, type Room } from "./room.ts";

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
  const room = roomOf({ mem: 8, disk: 1 }, [job("a", { claim: { mem: 6 } })]);

  it("does not hold a start whose claim is its need", () => {
    expect(startFacts(room, job("b", { claim: { mem: 2 } })).safe).toBe(true);
  });

  it("holds a start whose claim is above its need on a resource, also one that its needs do not name", () => {
    expect(startFacts(room, job("b", { needs: { mem: 3 }, claim: { mem: 8 } })).safe).toBe(false);
    expect(startFacts(room, job("b", { claim: { disk: 2 } })).safe).toBe(false);
  });
});
