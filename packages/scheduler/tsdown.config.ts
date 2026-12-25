import { defineConfig } from "tsdown";

// The build of the package for npm: ES modules and their declarations in build/. The workspace uses the source.
export default defineConfig({
  entry: { index: "src/index.ts", "multiqueue/index": "src/multiqueue/index.ts", "simulate/index": "src/simulate/index.ts", "lease-tree": "src/lease-tree.ts", "state-at": "src/state-at.ts", "context/index": "src/context/index.ts", "topology/index": "src/topology/index.ts", "worth/index": "src/worth/index.ts", "load/index": "src/load/index.ts" },
  outDir: "build",
  format: "esm",
  platform: "neutral",
  sourcemap: true,
  publint: true,
});
