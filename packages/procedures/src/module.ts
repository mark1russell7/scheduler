/** The module of the procedures. A host gives it to `createRegistry`. The import registers nothing. */
import { definePackage, type PackageDefinition, type ProcedureModule } from "@procedures/client/browser";
import { schedulerProcedures } from "./procedures.ts";

const definition: PackageDefinition = definePackage("@procedures/scheduler", [...schedulerProcedures]);

/** The module with the procedures of the scheduler. */
export const schedulerModule: ProcedureModule = definition.module;

/** This function registers the procedures in a registry. The default is the global registry. */
export const registerSchedulerProcedures: PackageDefinition["register"] = definition.register;

export default schedulerModule;
