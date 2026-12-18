/** The import of this module registers the procedures in the global registry. */
import { registerSchedulerProcedures } from "./module.ts";

export * from "./module.ts";

registerSchedulerProcedures();
