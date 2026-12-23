import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // Under the mutation tests, the instrumented code is slow. A test past the default limit of 5 s then reads as a fault.
    testTimeout: 30_000,
  },
});
