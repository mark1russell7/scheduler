/** The tests of the schemas: each one takes a full document with no change, refuses a wrong value at each place, and names its fields for a client. */
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { SCHEMA_DOCUMENTS } from "../test/documents.ts";
import { schedulerModule, schedulerProcedures } from "./index.ts";
import { scenarioPolicyInputSchema } from "./schemas.ts";

type Path = readonly (string | number)[];

/** This function gives the path of each value in a document: the document, each record, each list and each leaf. */
function pathsOf(value: unknown, path: Path = []): Path[] {
  if (typeof value !== "object" || value === null) return [path];
  const entries: [string | number, unknown][] = Array.isArray(value) ? [...value.entries()] : Object.entries(value);
  return [path, ...entries.flatMap(([key, child]) => pathsOf(child, [...path, key]))];
}

/** This function gives a copy of a document with another value at a path. */
function withValue(document: unknown, path: Path, value: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return value;
  if (Array.isArray(document)) return document.map((each: unknown, i) => (i === key ? withValue(each, rest, value) : each));
  const record = document as Readonly<Record<string, unknown>>;
  return { ...record, [key]: withValue(record[key], rest, value) };
}

/** No field of the procedures takes a list that holds null. */
const WRONG = [null];

/** This function gives each description in a JSON Schema, with its path. A field with the name `description` has a schema, not a text. */
function descriptionsOf(schema: unknown, path = "$"): [string, string][] {
  if (typeof schema !== "object" || schema === null) return [];
  return Object.entries(schema).flatMap(([key, child]): [string, string][] => (key === "description" && typeof child === "string" ? [[path, child]] : descriptionsOf(child, `${path}.${key}`)));
}

describe("the schemas of the procedures", () => {
  it.each(SCHEMA_DOCUMENTS)("takes a document with each field, and changes nothing: $name", ({ schema, documents }) => {
    for (const document of documents) expect(schema.parse(document)).toEqual(document);
  });

  it.each(SCHEMA_DOCUMENTS)("refuses a wrong value at each place: $name", ({ schema, documents }) => {
    const accepted = documents.flatMap((document) => pathsOf(document).filter((path) => schema.safeParse(withValue(document, path, WRONG)).success));
    expect(accepted.map((path) => path.join("."))).toEqual([]);
  });

  it("takes a policy block of any form in scheduler.scenarioPolicy, and no other field", () => {
    for (const policy of [WRONG, "text", null, { id: 7 }]) expect(scenarioPolicyInputSchema.parse({ policy })).toEqual({ policy });
    expect(scenarioPolicyInputSchema.safeParse({ block: {} }).success).toBe(false);
  });
});

describe("the texts that a client reads", () => {
  it.each(schedulerProcedures.map((procedure) => ({ name: procedure.path.join("."), procedure })))("has a text in each description of a field: $name", ({ procedure }) => {
    const schemas = { input: procedure.input, output: procedure.output };
    const descriptions = Object.entries(schemas).flatMap(([side, schema]) => descriptionsOf(z.toJSONSchema(schema as unknown as z.ZodType), side));
    expect(descriptions.filter(([, text]) => !/^[A-Z].*\w+ \w+/.test(text))).toEqual([]);
  });

  it("names the module as the package", () => {
    expect(schedulerModule.name).toBe("@procedures/scheduler");
  });

  it("tells what each procedure gives, in its own words, and that the output is JSON", () => {
    const texts = schedulerProcedures.map((procedure) => procedure.metadata["description"]);
    expect(texts.filter((text) => typeof text !== "string" || !/^[A-Z][a-z]+ .{20,}[^.]$/.test(text))).toEqual([]);
    expect(new Set(texts).size).toBe(schedulerProcedures.length);
    expect(schedulerProcedures.map((procedure) => procedure.metadata["output"])).toEqual(schedulerProcedures.map(() => "json"));
  });
});
