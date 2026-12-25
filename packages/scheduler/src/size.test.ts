import { distributionOf, random, remainderQuantile } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { sizeProblem, sizeQuantile, sizeRemaining, type JobSize } from "./size.ts";

/** This function gives a value from JSON as a size. The check of a size reads such values. */
const fromJson = (text: string): JobSize => JSON.parse(text) as JobSize;

describe("the size of a job", () => {
  it("accepts a finite number of 0 or more", () => {
    expect(sizeProblem(0)).toBeUndefined();
    expect(sizeProblem(3.5)).toBeUndefined();
    expect(sizeProblem(-1)).toBe("-1 is not a finite number of 0 or more");
    expect(sizeProblem(Number.NaN)).toBe("NaN is not a finite number of 0 or more");
    expect(sizeProblem(Number.POSITIVE_INFINITY)).toBe("Infinity is not a finite number of 0 or more");
  });

  it("accepts a law of sizes: measured values, a family with parameters, or a mixture", () => {
    expect(sizeProblem({ family: "recorded", values: [1, 2, 5] })).toBeUndefined();
    expect(sizeProblem({ family: "lognormal", mu: 1, sigma: 0.5 })).toBeUndefined();
    expect(sizeProblem({ family: "lognormal", mu: [0, 2], sigma: 0.5 })).toBeUndefined();
    const parts = [
      { weight: 1, part: { family: "recorded", values: [1, 2] } },
      { weight: 3, part: { family: "lognormal", mu: 1, sigma: 0.5 } },
    ] as const;
    expect(sizeProblem({ family: "mixture", parts })).toBeUndefined();
  });

  it("finds a law that is not good", () => {
    expect(sizeProblem({ family: "recorded", values: [] })).toBe("recorded: the list of the values is empty");
    expect(sizeProblem({ family: "recorded", values: [1, -2] })).toBe("a recorded size is below 0");
    expect(sizeProblem({ family: "lognormal", mu: 1, sigma: -1 })).toBe("lognormal: sigma is -1, and it must be 0 or more");
    const parts = [
      { weight: 1, part: { family: "lognormal", mu: 1, sigma: 0.5 } },
      { weight: 1, part: { family: "mixture", parts: [{ weight: 1, part: { family: "recorded", values: [-1, 2] } }] } },
    ] as const;
    expect(sizeProblem({ family: "mixture", parts })).toBe("a recorded size is below 0");
  });

  it("finds a value from JSON that is not a size", () => {
    expect(sizeProblem(fromJson(`"large"`))).toBe("the size is not a number or a law");
    expect(sizeProblem(fromJson("null"))).toBe("the size is not a number or a law");
    expect(sizeProblem(fromJson(`{"family":"triangle"}`))).toBe("the family triangle is not a known law");
    expect(sizeProblem(fromJson("{}"))).toBe("the family undefined is not a known law");
    expect(sizeProblem(fromJson(`{"family":"lognormal","mu":1}`))).toBe("the law lacks a field or has a field of a wrong type");
    expect(sizeProblem(fromJson(`{"family":"recorded"}`))).toBe("the law lacks a field or has a field of a wrong type");
  });

  it("gives the quantile of a size", () => {
    expect(sizeQuantile(7, 0.5)).toBe(7);
    expect(sizeQuantile(7, 0.99)).toBe(7);
    const measured: JobSize = { family: "recorded", values: [5, 1, 3, 2, 4] };
    expect([0, 0.1, 0.5, 0.9, 1].map((p) => sizeQuantile(measured, p))).toEqual([1, 1, 3, 5, 5]);
    expect(() => sizeQuantile(measured, 1.5)).toThrow(RangeError);
    expect(() => sizeQuantile({ family: "recorded", values: [] }, 0.5)).toThrow(RangeError);
  });

  it("gives a quantile of the rest of a size after a done part", () => {
    expect([sizeRemaining(7, 3, 0.5), sizeRemaining(7, 9, 0.5), sizeRemaining(7, -2, 0.5)]).toEqual([4, 0, 7]);
    const measured: JobSize = { family: "recorded", values: [5, 1, 3, 2, 4] };
    // With no done part, the rest is the quantile of the size.
    expect([0, 0.1, 0.5, 0.9, 1].map((p) => sizeRemaining(measured, 0, p))).toEqual([0, 0.1, 0.5, 0.9, 1].map((p) => sizeQuantile(measured, p)));
    // After 2.5 units, the sizes 3, 4 and 5 remain. Their median is 4, so the median of the rest is 1.5.
    expect(sizeRemaining(measured, 2.5, 0.5)).toBe(1.5);
    expect(sizeRemaining(measured, 4.5, 0.5)).toBe(0.5);
    // A job that ran past each size of its law gets the rest 0.
    expect(sizeRemaining(measured, 5, 0.5)).toBe(0);
    expect(sizeRemaining(measured, 50, 0.9)).toBe(0);
    expect(() => sizeRemaining(measured, 1, 1.5)).toThrow(RangeError);
    const law: JobSize = { family: "lognormal", mu: [0, 2], sigma: 1 };
    expect(sizeRemaining(law, 0, 0.5, 3)).toBe(sizeQuantile(law, 0.5, 3));
    // The size of a job that ran for a time is above that time, so the done part and the rest are above the plain quantile.
    expect(sizeRemaining(law, 2, 0.5, 3) + 2).toBeGreaterThan(sizeQuantile(law, 0.5, 3));
  });

  it("gives the distance to the next measured size at the probability 0", () => {
    const measured: JobSize = { family: "recorded", values: [5, 1, 3, 2, 4] };
    // The sizes above 2 are 3, 4 and 5. The least rest is 1, and not 0.
    expect(sizeRemaining(measured, 2, 0)).toBe(1);
    expect(sizeRemaining(measured, 2.5, 0)).toBe(0.5);
    expect(sizeRemaining(measured, 5, 0)).toBe(0);
  });

  it("gives the value of the home function, and a rest also for a done part that is not finite", () => {
    const law = { family: "lognormal", mu: 1, sigma: 0.8 } as const;
    for (const done of [0.01, 1, 4, 40]) for (const p of [0, 0.2, 0.5, 0.95]) expect(sizeRemaining(law, done, p)).toBe(remainderQuantile(distributionOf(law, random(0)), done, p));
    expect(sizeRemaining(law, Number.POSITIVE_INFINITY, 0.5)).toBe(0);
    expect(sizeRemaining(law, Number.NaN, 0.5)).toBe(sizeQuantile(law, 0.5));
  });

  it("fixes a range parameter of a law by the seed", () => {
    const law: JobSize = { family: "lognormal", mu: [0, 2], sigma: 0.5 };
    expect(sizeQuantile(law, 0.5, 1)).toBe(sizeQuantile(law, 0.5, 1));
    expect(sizeQuantile(law, 0.5, 1)).not.toBe(sizeQuantile(law, 0.5, 2));
    expect(sizeQuantile(law, 0.9, 1)).toBeGreaterThan(sizeQuantile(law, 0.1, 1));
  });
});
