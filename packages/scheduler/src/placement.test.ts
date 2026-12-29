import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { deepFreeze } from "../test/support.ts";
import { placeJob, type PlacementInput, type PlacementMachine } from "./placement.ts";

const machine = (id: string, rest: Partial<PlacementMachine> = {}): PlacementMachine => ({ id, capacity: { memory: 8 }, free: { memory: 0 }, roomMs: 1000, copyMs: 100, ...rest });
const place = (machines: readonly PlacementMachine[], job: Partial<PlacementInput["job"]> = {}) => placeJob({ job: { home: "a", needs: { memory: 4 }, ...job }, machines });
const room = { free: { memory: 4 } };

describe("placeJob", () => {
  it("keeps the job at home when the home has the room, also when another machine has a free copy", () => {
    expect(place([machine("b", { ...room, copyMs: 0 }), machine("a", { ...room, copyMs: 900 })])).toEqual({
      machine: "a",
      cause: "home-room",
      readyMs: 0,
      options: [
        { machine: "a", fit: "room", readyMs: 0 },
        { machine: "b", fit: "room", readyMs: 0 },
      ],
    });
  });

  it("moves the job only when it is ready on the other machine strictly before it is ready at home", () => {
    const answer = (copyMs: number) => place([machine("a"), machine("b", { ...room, copyMs })]);
    expect(answer(999)).toMatchObject({ machine: "b", cause: "earlier", readyMs: 999 });
    expect(answer(1000)).toMatchObject({ machine: "a", cause: "home-wait", readyMs: 1000 });
  });

  it("adds the copy to the wait of another machine", () => {
    const answer = (roomMs: number) => place([machine("a"), machine("b", { roomMs, copyMs: 300 })]);
    expect(answer(600)).toMatchObject({ machine: "b", readyMs: 900 });
    expect(answer(700)).toMatchObject({ machine: "a", readyMs: 1000 });
  });

  it("keeps the files of a job in its zone", () => {
    const machines = [machine("a", { zone: "inner" }), machine("b", { ...room, zone: "outer" }), machine("c", room)];
    expect(place(machines, { zone: "inner" })).toMatchObject({ machine: "a", cause: "home-wait", options: [{ fit: "wait" }, { fit: "zone", readyMs: null }, { fit: "zone", readyMs: null }] });
    expect(place(machines)).toMatchObject({ machine: "b", cause: "earlier" });
  });

  it("does not give a machine that is too small, or a machine with no amount of a needed resource", () => {
    const machines = [machine("a", { capacity: { memory: 2 } }), machine("b", { capacity: { memory: 3 } }), machine("c", { roomMs: 9000 })];
    expect(place(machines)).toMatchObject({ machine: "c", cause: "earlier", readyMs: 9100, options: [{ fit: "small" }, { fit: "small" }, { fit: "wait" }] });
    // The name of a field that each object inherits is not an amount.
    expect(place(machines, { needs: { toString: 1 } })).toMatchObject({ machine: null, cause: "none", readyMs: null });
  });

  it("chooses a known time before an unknown time, and it waits at home when no time is known", () => {
    const unknown = { roomMs: null };
    expect(place([machine("a", unknown), machine("b", { roomMs: 50_000 })])).toMatchObject({ machine: "b", cause: "earlier" });
    expect(place([machine("a", unknown), machine("b", unknown)])).toMatchObject({ machine: "a", cause: "home-wait", readyMs: null });
    expect(place([machine("a", { capacity: {} }), machine("b", unknown)])).toMatchObject({ machine: null, cause: "none", options: [{ fit: "small" }, { fit: "unknown" }] });
  });

  it("refuses a bad input and names the fault", () => {
    expect(() => place([machine("b")])).toThrow(new RangeError("The home a of the job is not a machine of the input."));
    expect(() => place([machine("a"), machine("a")])).toThrow(new RangeError("The machine a is two times in the input."));
    expect(() => place([machine("a")], { needs: { memory: -1 } })).toThrow("The job has an amount of memory");
    expect(() => place([machine("a", { capacity: { memory: Number.NaN } })])).toThrow("The machine a has an amount of memory");
    expect(() => place([machine("a", { free: { memory: Infinity } })])).toThrow("The machine a has an amount of memory");
    expect(() => place([machine("a", { roomMs: -1 })])).toThrow("a time to its room");
    expect(() => place([machine("a", { copyMs: Number.NaN })])).toThrow("a copy time");
  });

  it("holds its rules on random pools", async () => {
    const amounts = fc.record({ memory: fc.integer({ min: 0, max: 8 }), cpu: fc.integer({ min: 0, max: 4 }) });
    const zone = fc.constantFrom(undefined, "inner", "outer");
    const machines = fc.uniqueArray(
      fc.record({ id: fc.constantFrom("a", "b", "c", "d", "e"), zone, capacity: amounts, free: amounts, roomMs: fc.option(fc.integer({ min: 0, max: 20 })), copyMs: fc.integer({ min: 0, max: 10 }) }),
      { minLength: 1, maxLength: 5, selector: ({ id }) => id },
    );
    const seen = new Set<string>();
    await fc.assert(
      fc.property(machines, amounts, zone, (pool, needs, jobZone) => {
        const job = { home: pool[0]?.id ?? "", needs, zone: jobZone };
        const input = deepFreeze({ job, machines: pool });
        const result = placeJob(input);
        seen.add(result.cause);
        // The order of the machines does not change the answer.
        expect(placeJob({ job, machines: [...pool].reverse() })).toEqual(result);
        expect(result.options.map((option) => option.machine)).toEqual(pool.map(({ id }) => id).sort());
        // The answer is a machine that can hold the job in its zone, and no machine is ready before it.
        const chosen = pool.find(({ id }) => id === result.machine);
        const ready = result.options.flatMap(({ readyMs }) => (readyMs === null ? [] : [readyMs]));
        if (chosen === undefined) {
          expect(ready).toEqual([]);
          return;
        }
        expect(needs.memory <= chosen.capacity.memory && needs.cpu <= chosen.capacity.cpu).toBe(true);
        expect(jobZone === undefined || chosen.zone === jobZone).toBe(true);
        expect(result.readyMs).toBe(ready.length === 0 ? null : Math.min(...ready));
        // The job leaves its home only for a strictly earlier start.
        const home = result.options.find(({ machine: id }) => id === job.home);
        expect(result.machine !== job.home).toBe(ready.length > 0 && Math.min(...ready) < (home?.readyMs ?? Infinity));
      }),
      { seed: seedOf("placement: the rules"), numRuns: 1000 },
    );
    expect([...seen].sort()).toEqual(["earlier", "home-room", "home-wait", "none"]);
  });
});
